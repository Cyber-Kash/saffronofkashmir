"""Fail when the migrations and worker/schema.sql disagree.

worker/schema.sql is the current definition of the D1 database. The live
database is never rebuilt from it: it is changed by running the files in
worker/migrations/ in order, in the D1 console. If the two drift, the
local test harness (which builds from schema.sql) tests a database that
does not exist in production.

This builds one database from schema.sql and another from every migration
in order, then compares every table and index, column by column and
constraint by constraint. It also puts a row in after 001 and checks that
the later migrations carry it across, because a migration that copies a
table can lose rows without any schema difference.

    python tools/check_schema.py

Exit 0 when they match. Exit 1, naming each difference, when they do not.
"""
import glob
import os
import re
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(ROOT, 'worker', 'schema.sql')
MIGRATIONS = sorted(glob.glob(os.path.join(ROOT, 'worker', 'migrations', '[0-9][0-9][0-9]_*.sql')))

SAMPLE = {
    'id': 'SOK-261201-ABCD', 'created_at': '2026-12-01T10:00:00.000Z', 'status': 'confirmed',
    'product': 'saffron-1g', 'quantity': 2, 'unit_price': 65, 'currency': 'AED', 'name': 'Check Row',
    'phone': '+971500000000', 'country': 'AE', 'city': 'Dubai', 'address': 'Test address 1',
    'contact_pref': 'whatsapp', 'consent_at': '2026-12-01T10:00:00.000Z',
}


def normalise(sql):
    sql = re.sub(r'--[^\n]*', ' ', sql or '')
    sql = sql.replace('"', '').replace('`', '')
    sql = re.sub(r'\s+', ' ', sql).strip().lower()
    sql = sql.replace('if not exists ', '')
    sql = re.sub(r'\s*([(),])\s*', r'\1', sql)
    return sql


def objects(db):
    rows = db.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").fetchall()
    out = {}
    for kind, name, sql in rows:
        out[(kind, name)] = normalise(sql)
        if kind == 'table':
            out[('columns', name)] = db.execute('PRAGMA table_info(%s)' % name).fetchall()
    return out


def main():
    problems = []
    if not MIGRATIONS:
        print('FAIL no migrations found in worker/migrations/')
        return 1

    fresh = sqlite3.connect(':memory:')
    with open(SCHEMA, encoding='utf-8') as f:
        fresh.executescript(f.read())

    moved = sqlite3.connect(':memory:')
    for i, path in enumerate(MIGRATIONS):
        with open(path, encoding='utf-8') as f:
            moved.executescript(f.read())
        if i == 0:
            cols = ', '.join(SAMPLE)
            marks = ', '.join('?' for _ in SAMPLE)
            moved.execute('INSERT INTO orders (%s) VALUES (%s)' % (cols, marks), list(SAMPLE.values()))

    want, got = objects(fresh), objects(moved)
    tables = [k for k in want if k[0] == 'table']
    if not tables:
        problems.append('schema.sql defines no tables, so there was nothing to compare')

    for key in sorted(set(want) | set(got)):
        if key not in got:
            problems.append('%s %s is in schema.sql but no migration creates it' % key)
        elif key not in want:
            problems.append('%s %s is created by a migration but missing from schema.sql' % key)
        elif want[key] != got[key]:
            problems.append('%s %s differs:\n    schema.sql: %s\n    migrations: %s' % (key[0], key[1], want[key], got[key]))

    row = moved.execute('SELECT id, status, stage_at, payment_status, source, version FROM orders').fetchall()
    expect = [(SAMPLE['id'], SAMPLE['status'], SAMPLE['created_at'], 'unpaid', 'web', 0)]
    if row != expect:
        problems.append('the row written after 001 did not come through the migrations intact: %r, expected %r' % (row, expect))

    compared = len([k for k in want if k[0] in ('table', 'index')])
    if problems:
        for p in problems:
            print('FAIL ' + p)
        print('%d problem(s) across %d migrations and %d tables and indexes' % (len(problems), len(MIGRATIONS), compared))
        return 1
    print('OK %d migrations build what schema.sql builds: %d tables and indexes compared, sample row carried across'
          % (len(MIGRATIONS), compared))
    return 0


if __name__ == '__main__':
    sys.exit(main())
