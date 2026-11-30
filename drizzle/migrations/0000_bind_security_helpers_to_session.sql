CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND _user_id IS DISTINCT FROM auth.uid() THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.user_roles
      WHERE user_id = _user_id
        AND role = _role
    )
  END
$function$;

CREATE OR REPLACE FUNCTION public.is_account_active(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND _uid IS DISTINCT FROM auth.uid() THEN false
    ELSE NOT COALESCE(
      (SELECT p.is_disabled FROM public.profiles p WHERE p.user_id = _uid),
      false
    )
  END
$function$;

CREATE OR REPLACE FUNCTION public.parent_owner_id(_uid uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND _uid IS DISTINCT FROM auth.uid() THEN NULL::uuid
    ELSE (
      SELECT cu.parent_user_id
      FROM public.child_users cu
      WHERE cu.user_id = _uid
        AND cu.is_disabled = false
    )
  END
$function$;

CREATE OR REPLACE FUNCTION public.is_child_user(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND _uid IS DISTINCT FROM auth.uid() THEN false
    ELSE EXISTS (SELECT 1 FROM public.child_users cu WHERE cu.user_id = _uid)
  END
$function$;

CREATE OR REPLACE FUNCTION public.child_can(_uid uuid, _module text, _action text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND _uid IS DISTINCT FROM auth.uid() THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.child_users cu
      JOIN public.child_permissions cp ON cp.child_user_id = cu.id
      WHERE cu.user_id = _uid
        AND cu.is_disabled = false
        AND cp.module = _module
        AND NOT COALESCE(
          (SELECT p.is_disabled FROM public.profiles p WHERE p.user_id = cu.parent_user_id),
          false
        )
        AND CASE _action
              WHEN 'view' THEN cp.can_view
              WHEN 'create' THEN cp.can_create
              WHEN 'edit' THEN cp.can_edit
              WHEN 'delete' THEN cp.can_delete
              ELSE false
            END
    )
  END
$function$;

REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_account_active(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.parent_owner_id(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_child_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.child_can(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.next_serial_no(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_account_active(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.parent_owner_id(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_child_user(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.child_can(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.next_serial_no(uuid) TO authenticated, service_role;
