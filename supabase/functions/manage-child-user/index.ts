import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createInMemoryRateLimiter,
  jsonResponse,
  preflightResponse,
  readJsonBody,
  trustedClientIp,
} from "../_shared/httpSecurity.ts";

const CHILD_EMAIL_DOMAIN = "childuser.local";
const MODULES = [
  "dashboard", "customers", "new_transaction", "total_records", "gold_records",
  "silver_records", "combination_records", "jama", "reports", "reminders",
  "whatsapp", "sms", "settings",
] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const allowManagement = createInMemoryRateLimiter(30, 60_000);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const clamp = (value: unknown, maxLength: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
};

const normalizeUsername = (username: string) =>
  username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");

function normalizeOptionalEmail(value: unknown): { ok: true; email: string | null } | { ok: false } {
  if (value == null) return { ok: true, email: null };
  if (typeof value !== "string") return { ok: false };
  const email = value.trim().toLowerCase();
  if (!email) return { ok: true, email: null };
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false };
  return { ok: true, email };
}

type PermissionInput = {
  module: (typeof MODULES)[number];
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
};

function sanitizePermissions(raw: unknown): PermissionInput[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const result: PermissionInput[] = [];
  for (const value of raw) {
    if (!isRecord(value) || typeof value.module !== "string" || !MODULES.includes(value.module as (typeof MODULES)[number])) {
      return null;
    }
    if (seen.has(value.module)) return null;
    const booleanFields = ["can_view", "can_create", "can_edit", "can_delete"] as const;
    if (booleanFields.some((field) => typeof value[field] !== "boolean")) return null;
    seen.add(value.module);
    result.push({
      module: value.module as (typeof MODULES)[number],
      can_view: value.can_view as boolean,
      can_create: value.can_create as boolean,
      can_edit: value.can_edit as boolean,
      can_delete: value.can_delete as boolean,
    });
  }
  return result;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflightResponse(req);
  if (req.method !== "POST") {
    return jsonResponse(req, { error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
  }
  if (!allowManagement(trustedClientIp(req))) {
    return jsonResponse(req, { error: "Too many requests. Please try again later." }, 429, { "Retry-After": "60" });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse(req, { error: "User management is temporarily unavailable" }, 503);
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return jsonResponse(req, { error: "Unauthorized" }, 401);
    const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: userData, error: userError } = await authClient.auth.getUser();
    const caller = userData.user;
    if (userError || !caller) return jsonResponse(req, { error: "Unauthorized" }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data: callerChild, error: childCheckError } = await admin
      .from("child_users")
      .select("id")
      .eq("user_id", caller.id)
      .maybeSingle();
    if (childCheckError) return jsonResponse(req, { error: "Unable to verify account access" }, 500);
    if (callerChild) return jsonResponse(req, { error: "Child users cannot manage users" }, 403);

    const { data: parentProfile, error: profileError } = await admin
      .from("profiles")
      .select("user_id, is_disabled")
      .eq("user_id", caller.id)
      .maybeSingle();
    if (profileError) return jsonResponse(req, { error: "Unable to verify shop account" }, 500);
    if (!parentProfile) return jsonResponse(req, { error: "Shop profile not found" }, 403);
    if (parentProfile.is_disabled) return jsonResponse(req, { error: "Your account is suspended" }, 403);

    const parsedBody = await readJsonBody(req, 32 * 1024);
    if (!parsedBody.ok || !isRecord(parsedBody.value)) {
      return jsonResponse(req, { error: "Invalid request body" }, 400);
    }
    const body = parsedBody.value;
    const action = body.action;
    const allowedActions = ["create", "update", "toggle", "reset_password", "delete"];
    if (typeof action !== "string" || !allowedActions.includes(action)) {
      return jsonResponse(req, { error: "Unknown action" }, 400);
    }

    let child: { id: string; user_id: string } | null = null;
    if (action !== "create") {
      const childId = clamp(body.child_id, 64);
      if (!childId || !UUID_PATTERN.test(childId)) return jsonResponse(req, { error: "A valid child user ID is required" }, 400);
      const { data, error } = await admin
        .from("child_users")
        .select("id, user_id, parent_user_id")
        .eq("id", childId)
        .maybeSingle();
      if (error) return jsonResponse(req, { error: "Unable to verify child user" }, 500);
      if (!data || data.parent_user_id !== caller.id) return jsonResponse(req, { error: "Child user not found" }, 404);
      child = { id: data.id, user_id: data.user_id };
    }

    if (action === "create") {
      const fullName = clamp(body.full_name, 100);
      const usernameRaw = clamp(body.username, 50);
      const mobile = clamp(body.mobile, 20);
      const emailResult = normalizeOptionalEmail(body.email);
      const password = typeof body.password === "string" ? body.password : "";
      const isDisabled = body.is_disabled === undefined ? false : body.is_disabled;
      const permissions = sanitizePermissions(body.permissions);
      if (!fullName || !usernameRaw || !mobile) {
        return jsonResponse(req, { error: "Full name, username and mobile are required" }, 400);
      }
      if (typeof isDisabled !== "boolean" || !emailResult.ok || !permissions) {
        return jsonResponse(req, { error: "Invalid child user details or permissions" }, 400);
      }
      if (password.length < 6 || password.length > 200) {
        return jsonResponse(req, { error: "Password must be 6-200 characters" }, 400);
      }
      if (!/^\d{10}$/.test(mobile)) return jsonResponse(req, { error: "Mobile number must be exactly 10 digits" }, 400);

      const username = normalizeUsername(usernameRaw);
      if (username.length < 3 || username.length > 50) {
        return jsonResponse(req, { error: "Username must be at least 3 valid characters" }, 400);
      }
      const { data: existing, error: usernameError } = await admin
        .from("child_users")
        .select("id")
        .eq("username", username)
        .maybeSingle();
      if (usernameError) return jsonResponse(req, { error: "Unable to verify username availability" }, 500);
      if (existing) return jsonResponse(req, { error: "That username is already taken" }, 400);

      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email: `${username}@${CHILD_EMAIL_DOMAIN}`,
        password,
        email_confirm: true,
        user_metadata: { child_of: caller.id, full_name: fullName },
      });
      if (createError || !created?.user) return jsonResponse(req, { error: "Could not create child login" }, 400);

      const { data: row, error: rowError } = await admin.from("child_users").insert({
        user_id: created.user.id,
        parent_user_id: caller.id,
        full_name: fullName,
        username,
        email: emailResult.email,
        mobile,
        is_disabled: isDisabled,
      }).select("id").single();
      if (rowError || !row) {
        await admin.auth.admin.deleteUser(created.user.id);
        return jsonResponse(req, { error: "Failed to create child user" }, 500);
      }

      if (permissions.length) {
        const { error: permissionError } = await admin.from("child_permissions").insert(
          permissions.map((permission) => ({ ...permission, child_user_id: row.id })),
        );
        if (permissionError) {
          await admin.from("child_permissions").delete().eq("child_user_id", row.id);
          await admin.from("child_users").delete().eq("id", row.id);
          await admin.auth.admin.deleteUser(created.user.id);
          return jsonResponse(req, { error: "Failed to save child permissions" }, 500);
        }
      }
      return jsonResponse(req, { success: true, child_id: row.id });
    }

    if (!child) return jsonResponse(req, { error: "Child user not found" }, 404);

    if (action === "update") {
      const fullName = clamp(body.full_name, 100);
      const mobile = clamp(body.mobile, 20);
      const emailResult = normalizeOptionalEmail(body.email);
      const isDisabled = body.is_disabled;
      const permissions = sanitizePermissions(body.permissions);
      if (!fullName || !mobile) return jsonResponse(req, { error: "Full name and mobile are required" }, 400);
      if (typeof isDisabled !== "boolean" || !emailResult.ok || !permissions) {
        return jsonResponse(req, { error: "Invalid child user details or permissions" }, 400);
      }
      if (!/^\d{10}$/.test(mobile)) return jsonResponse(req, { error: "Mobile number must be exactly 10 digits" }, 400);

      const { error: updateError } = await admin.from("child_users")
        .update({ full_name: fullName, mobile, email: emailResult.email, is_disabled: isDisabled })
        .eq("id", child.id);
      if (updateError) return jsonResponse(req, { error: "Failed to update child user" }, 500);

      if (permissions.length) {
        const { error: permissionError } = await admin.from("child_permissions")
          .upsert(permissions.map((permission) => ({ ...permission, child_user_id: child.id })), {
            onConflict: "child_user_id,module",
          });
        if (permissionError) return jsonResponse(req, { error: "Failed to save child permissions" }, 500);
      }
      return jsonResponse(req, { success: true });
    }

    if (action === "toggle") {
      if (typeof body.is_disabled !== "boolean") return jsonResponse(req, { error: "A valid status is required" }, 400);
      const { error } = await admin.from("child_users")
        .update({ is_disabled: body.is_disabled })
        .eq("id", child.id);
      if (error) return jsonResponse(req, { error: "Failed to change status" }, 500);
      return jsonResponse(req, { success: true });
    }

    if (action === "reset_password") {
      const password = typeof body.password === "string" ? body.password : "";
      if (password.length < 6 || password.length > 200) {
        return jsonResponse(req, { error: "Password must be 6-200 characters" }, 400);
      }
      const { error } = await admin.auth.admin.updateUserById(child.user_id, { password });
      if (error) return jsonResponse(req, { error: "Failed to reset password" }, 500);
      return jsonResponse(req, { success: true });
    }

    if (action === "delete") {
      const { error: permissionError } = await admin.from("child_permissions").delete().eq("child_user_id", child.id);
      if (permissionError) return jsonResponse(req, { error: "Failed to remove child permissions" }, 500);
      const { error: rowError } = await admin.from("child_users").delete().eq("id", child.id);
      if (rowError) return jsonResponse(req, { error: "Failed to remove child user" }, 500);
      const { error: deleteError } = await admin.auth.admin.deleteUser(child.user_id);
      if (deleteError) return jsonResponse(req, { error: "Failed to delete child login" }, 500);
      return jsonResponse(req, { success: true });
    }

    return jsonResponse(req, { error: "Unknown action" }, 400);
  } catch {
    return jsonResponse(req, { error: "Request failed" }, 500);
  }
});