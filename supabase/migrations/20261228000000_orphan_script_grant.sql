-- M6 #250 (ADR 0063): the orphan-objects script (ADR 0057) reads public.files.object_path through
-- the REST API with the secret key, which runs as service_role. Hosted projects give service_role
-- no select on new public tables (porchlet-r6 default ACL: service_role=Dxtm); the local stack gives
-- it every privilege. Revoke whatever the defaults gave, then grant the one column the script reads,
-- so both end up the same and the local CI test exercises this grant.
revoke all on table public.files from service_role;
grant select (object_path) on table public.files to service_role;
