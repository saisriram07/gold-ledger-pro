REVOKE ALL ON FUNCTION public.is_child_user(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.next_serial_no(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_child_user(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.next_serial_no(uuid) TO service_role;
