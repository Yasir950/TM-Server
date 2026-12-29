-- One row per service and UTC day: how many of the checks that ran found it working
create table if not exists days (
  service text not null,
  day text not null,
  ok integer not null default 0,
  total integer not null default 0,
  primary key (service, day)
);
-- The latest check. failing: checks in a row that failed
create table if not exists latest (
  service text primary key,
  up integer not null,
  failing integer not null default 0,
  ms integer,
  checked_at integer not null
);
create table if not exists incidents (
  id integer primary key autoincrement,
  service text not null,
  started_at integer not null,
  ended_at integer
);
create unique index if not exists one_open_incident on incidents (service) where ended_at is null;
