import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createInMemoryRateLimiter,
  jsonResponse,
  preflightResponse,
  readJsonBody,
  trustedClientIp,
} from "../_shared/httpSecurity.ts";

const ADMIN_INVITE_CODE = Deno.env.get("ADMIN_INVITE_CODE");
const allowRegistration = createInMemoryRateLimiter(5, 60_000);

function isEmail(value: unknown): value is string {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 255;
}

function clampString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflightResponse(req);
  if (req.method !== "POST") {
    return jsonResponse(req, { error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
  }

  if (!allowRegistration(trustedClientIp(req))) {
    return jsonResponse(req, { error: "Too many requests. Please try again later." }, 429, { "Retry-After": "60" });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(req, { error: "Registration is temporarily unavailable" }, 503);
    }

    const parsedBody = await readJsonBody(req, 16 * 1024);
    if (!parsedBody.ok || !parsedBody.value || typeof parsedBody.value !== "object" || Array.isArray(parsedBody.value)) {
      return jsonResponse(req, { error: "Invalid request body" }, 400);
    }
    const body = parsedBody.value as Record<string, unknown>;
    const emailRaw = typeof body.email === "string" ? body.email.trim().toLowerCase() : null;
    const email = isEmail(emailRaw) ? emailRaw : null;
    const password = typeof body.password === "string" ? body.password : null;
    const shopName = clampString(body.shop_name, 150);
    const ownerName = clampString(body.owner_name, 100);
    const phone = clampString(body.phone, 30);
    const address = body.address == null ? null : clampString(body.address, 500);
    const requestedRole = body.role === "admin" ? "admin" : "user";
    const inviteCode = typeof body.invite_code === "string" && body.invite_code.length <= 128
      ? body.invite_code
      : "";

    if (!email || !password || password.length < 6 || password.length > 200 || !shopName || !ownerName || !phone) {
      return jsonResponse(req, { error: "Missing or invalid required fields" }, 400);
    }

    if (requestedRole === "admin") {
      if (!ADMIN_INVITE_CODE) {
        return jsonResponse(req, { error: "Admin registration is not available" }, 503);
      }
      if (inviteCode !== ADMIN_INVITE_CODE) {
        return jsonResponse(req, { error: "Invalid admin invite code" }, 403);
      }
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data: userData, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (createError || !userData?.user) {
      return jsonResponse(req, { error: "Could not create account" }, 400);
    }

    const userId = userData.user.id;
    const { error: profileError } = await admin.from("profiles").insert({
      user_id: userId,
      shop_name: shopName,
      owner_name: ownerName,
      phone,
      address,
      email,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(userId);
      return jsonResponse(req, { error: "Failed to create account profile" }, 500);
    }

    const { error: roleError } = await admin.from("user_roles").insert({ user_id: userId, role: requestedRole });
    if (roleError) {
      await admin.from("profiles").delete().eq("user_id", userId);
      await admin.auth.admin.deleteUser(userId);
      return jsonResponse(req, { error: "Failed to assign account access" }, 500);
    }

    return jsonResponse(req, { success: true, user_id: userId });
  } catch {
    return jsonResponse(req, { error: "Registration failed" }, 500);
  }
});