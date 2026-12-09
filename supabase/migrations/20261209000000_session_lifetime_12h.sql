-- M6 #214 (ASVS 4.0.3 3.3.2 at L2): the absolute session lifetime is 12 hours, not 24. The idle
-- timeout stays 2 hours (ADR 0020). Both statements are data changes (ADR 0047), recorded in ADR 0062.

-- data-change: ADR 0062 the limits table has one row; its absolute lifetime goes from 24 to 12 hours
update private.session_limits set absolute_lifetime = interval '12 hours' where id;

-- Sessions that exist when this runs are held to the new limit straight away, as in
-- 20261124010000_session_limits.sql; their idle limit moves at their next refresh.
-- data-change: ADR 0062 shortens not_after on existing sessions; never lengthens it
update auth.sessions
set not_after = least(not_after, coalesce(created_at, now()) + (select absolute_lifetime from private.session_limits));
