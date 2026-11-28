import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createInMemoryRateLimiter,
  jsonResponse,
  preflightResponse,
  readJsonBody,
  trustedClientIp,
} from "../_shared/httpSecurity.ts";

const allowDeletion = createInMemoryRateLimiter(20, 60_000);
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflightResponse(req);
  if (req.method !== "POST") {
    return jsonResponse(req, { error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
  }

  if (!allowDeletion(trustedClientIp(req))) {
    return jsonResponse(req, { error: "Too many requests. Please try again later." }, 429, { "Retry-After": "60" });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse(req, { error: "User deletion is temporarily unavailable" }, 503);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return jsonResponse(req, { error: "Unauthorized" }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    const caller = userData.user;
    if (userError || !caller) return jsonResponse(req, { error: "Unauthorized" }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data: roles, error: roleError } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .eq("role", "admin");
    if (roleError) return jsonResponse(req, { error: "Unable to verify administrator access" }, 500);
    if (!roles?.length) return jsonResponse(req, { error: "Admin access required" }, 403);

    const parsedBody = await readJsonBody(req, 4 * 1024);
    if (!parsedBody.ok || !parsedBody.value || typeof parsedBody.value !== "object" || Array.isArray(parsedBody.value)) {
      return jsonResponse(req, { error: "Invalid request body" }, 400);
    }
    const userId = (parsedBody.value as Record<string, unknown>).user_id;
    if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) {
      return jsonResponse(req, { error: "A valid user ID is required" }, 400);
    }
    if (userId === caller.id) return jsonResponse(req, { error: "Cannot delete your own account" }, 400);

    const { error: transactionError } = await admin.from("transactions").delete().eq("user_id", userId);
    if (transactionError) return jsonResponse(req, { error: "Failed to remove user transactions" }, 500);
    const { error: rolesDeleteError } = await admin.from("user_roles").delete().eq("user_id", userId);
    if (rolesDeleteError) return jsonResponse(req, { error: "Failed to remove user access" }, 500);
    const { error: profileError } = await admin.from("profiles").delete().eq("user_id", userId);
    if (profileError) return jsonResponse(req, { error: "Failed to remove user profile" }, 500);

    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (deleteError) return jsonResponse(req, { error: "Failed to delete user" }, 500);
    return jsonResponse(req, { success: true });
  } catch {
    return jsonResponse(req, { error: "Failed to delete user" }, 500);
  }
});