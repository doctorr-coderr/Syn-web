create role syn_app login password 'syn_app' nobypassrls;
grant connect on database syn to syn_app;
grant usage on schema public to syn_app;
alter default privileges for role syn_owner in schema public
  grant select, insert, update, delete on tables to syn_app;
alter default privileges for role syn_owner in schema public
  grant usage, select on sequences to syn_app;