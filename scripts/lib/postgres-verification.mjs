import { createHash } from 'node:crypto';

export function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function qualified(schema, name) {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

/**
 * Call inside a REPEATABLE READ, READ ONLY transaction. No row values leave this
 * helper: JSONB text is hashed directly, with UTC/ISO timestamp output and a
 * deterministic bytewise order. Numeric values never pass through JS numbers.
 * Passing schema:null includes all non-system schemas, including extra tables.
 */
export async function snapshotPostgres(client, { schema = 'public', batchSize = 1000 } = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10000) {
    throw new Error('Invalid fingerprint batch size.');
  }
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
  await client.query('SET LOCAL extra_float_digits = 3');
  await client.query('SET LOCAL row_security = off');
  // Render regclass/default/FK definitions identically for different backup
  // and recovery roles, regardless of a role's personal schema/search path.
  await client.query('SET LOCAL search_path = pg_catalog');
  const schemas = (await client.query(`
    SELECT nspname AS name FROM pg_namespace
    WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%'
      AND ($1::text IS NULL OR nspname = $1)
    ORDER BY nspname COLLATE "C"
  `, [schema])).rows.map((row) => row.name);
  const tables = {};
  for (const currentSchema of schemas) {
    const relationRows = (await client.query(`
      SELECT c.relname AS name, c.relkind AS kind FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'm')
      ORDER BY c.relname COLLATE "C"
    `, [currentSchema])).rows;
    for (const relation of relationRows) {
      const table = qualified(currentSchema, relation.name);
      const columns = (await client.query(`
        SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
          a.attnotnull AS not_null, a.attidentity AS identity,
          a.attgenerated AS generated, pg_get_expr(d.adbin, d.adrelid) AS default,
          CASE WHEN a.attcollation = 0 THEN NULL ELSE co.collname END AS collation
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum
      `, [currentSchema, relation.name])).rows;
      const indexes = (await client.query(`
        SELECT ic.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
          i.indisvalid AS valid, i.indisready AS ready
        FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_class ic ON ic.oid = i.indexrelid
        WHERE n.nspname = $1 AND c.relname = $2 ORDER BY ic.relname COLLATE "C"
      `, [currentSchema, relation.name])).rows;
      const constraints = (await client.query(`
        SELECT co.conname AS name, co.contype AS type,
          pg_get_constraintdef(co.oid, true) AS definition,
          co.convalidated AS validated, co.condeferrable AS deferrable,
          co.condeferred AS deferred,
          ARRAY(SELECT a.attname::text FROM unnest(co.conkey) WITH ORDINALITY k(num, ord)
            JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = k.num ORDER BY k.ord) AS key_columns
        FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 ORDER BY co.conname COLLATE "C"
      `, [currentSchema, relation.name])).rows;
      const foreignKeys = (await client.query(`
        SELECT co.conname AS name, fn.nspname AS foreign_schema, fc.relname AS foreign_table,
          ARRAY(SELECT a.attname::text FROM unnest(co.conkey) WITH ORDINALITY k(num, ord)
            JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = k.num ORDER BY k.ord) AS columns,
          ARRAY(SELECT a.attname::text FROM unnest(co.confkey) WITH ORDINALITY k(num, ord)
            JOIN pg_attribute a ON a.attrelid = co.confrelid AND a.attnum = k.num ORDER BY k.ord) AS foreign_columns
        FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_class fc ON fc.oid = co.confrelid
        JOIN pg_namespace fn ON fn.oid = fc.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND co.contype = 'f'
        ORDER BY co.conname COLLATE "C"
      `, [currentSchema, relation.name])).rows;
      const relationships = [];
      for (const fk of foreignKeys) {
        const present = fk.columns.map((column) => `s.${quoteIdentifier(column)} IS NOT NULL`).join(' AND ');
        const join = fk.columns.map((column, index) =>
          `p.${quoteIdentifier(fk.foreign_columns[index])} = s.${quoteIdentifier(column)}`).join(' AND ');
        const result = await client.query(`SELECT count(*)::text AS count FROM ${table} s
          WHERE ${present} AND NOT EXISTS (SELECT 1 FROM ${qualified(fk.foreign_schema, fk.foreign_table)} p WHERE ${join})`);
        relationships.push({ name: fk.name, orphan_count: result.rows[0].count });
      }
      const hash = createHash('sha256');
      let offset = 0;
      const primary = constraints.find((constraint) => constraint.type === 'p');
      const order = primary?.key_columns.length
        ? primary.key_columns.map((column) => `t.${quoteIdentifier(column)}`).join(', ')
        : 'to_jsonb(t)::text COLLATE "C"';
      // Server-side cursor limits client memory and avoids re-sorting/re-reading
      // every preceding row for each page. Primary-key order uses existing indexes.
      await client.query(`DECLARE backup_fingerprint_cursor NO SCROLL CURSOR FOR
        SELECT to_jsonb(t)::text AS canonical_row FROM ${table} t ORDER BY ${order}`);
      for (;;) {
        const rows = (await client.query(`FETCH FORWARD ${batchSize} FROM backup_fingerprint_cursor`)).rows;
        for (const row of rows) {
          const bytes = Buffer.from(row.canonical_row, 'utf8');
          hash.update(String(bytes.length)).update(':').update(bytes).update('\n');
        }
        offset += rows.length;
        if (rows.length < batchSize) break;
      }
      await client.query('CLOSE backup_fingerprint_cursor');
      const count = (await client.query(`SELECT count(*)::text AS count FROM ${table}`)).rows[0].count;
      if (BigInt(count) !== BigInt(offset)) throw new Error('Fingerprint record count changed inside snapshot.');
      tables[`${currentSchema}.${relation.name}`] = {
        kind: relation.kind, count, sha256: hash.digest('hex'), columns, indexes, constraints, relationships,
      };
    }
  }
  const sequences = {};
  const sequenceRows = (await client.query(`
    SELECT s.schemaname AS schema, s.sequencename AS name, s.data_type AS type,
      s.start_value::text, s.min_value::text, s.max_value::text, s.increment_by::text,
      s.cycle, s.cache_size::text, tn.nspname AS table_schema, tc.relname AS table_name,
      a.attname AS column_name
    FROM pg_sequences s
    JOIN pg_namespace n ON n.nspname = s.schemaname
    JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = s.sequencename
    LEFT JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
    LEFT JOIN pg_class tc ON tc.oid = d.refobjid
    LEFT JOIN pg_namespace tn ON tn.oid = tc.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE s.schemaname = ANY($1::text[])
    ORDER BY s.schemaname COLLATE "C", s.sequencename COLLATE "C"
  `, [schemas])).rows;
  for (const sequence of sequenceRows) {
    const state = (await client.query(`SELECT last_value::text, is_called FROM ${qualified(sequence.schema, sequence.name)}`)).rows[0];
    let nextValueSafe = true;
    if (sequence.table_schema && sequence.column_name) {
      const extremes = (await client.query(`SELECT min(${quoteIdentifier(sequence.column_name)})::text AS min_id,
        max(${quoteIdentifier(sequence.column_name)})::text AS max_id
        FROM ${qualified(sequence.table_schema, sequence.table_name)}`)).rows[0];
      const increment = BigInt(sequence.increment_by);
      const next = BigInt(state.last_value) + (state.is_called ? increment : 0n);
      nextValueSafe = next >= BigInt(sequence.min_value) && next <= BigInt(sequence.max_value) &&
        (increment > 0n ? extremes.max_id === null || next > BigInt(extremes.max_id)
          : extremes.min_id === null || next < BigInt(extremes.min_id));
    }
    sequences[`${sequence.schema}.${sequence.name}`] = { ...sequence, ...state, next_value_safe: nextValueSafe };
  }
  const objects = (await client.query(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
      CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) ELSE NULL END AS definition
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('v', 'm', 'f')
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
  `, [schemas])).rows;
  const routines = (await client.query(`
    SELECT n.nspname AS schema, p.proname AS name,
      pg_get_function_identity_arguments(p.oid) AS arguments, pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ANY($1::text[]) AND p.prokind IN ('f', 'p', 'w')
    ORDER BY n.nspname COLLATE "C", p.proname COLLATE "C", pg_get_function_identity_arguments(p.oid) COLLATE "C"
  `, [schemas])).rows;
  const triggers = (await client.query(`
    SELECT n.nspname AS schema, c.relname AS table_name, t.tgname AS name,
      pg_get_triggerdef(t.oid, true) AS definition, t.tgenabled AS enabled
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY($1::text[]) AND NOT t.tgisinternal
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C", t.tgname COLLATE "C"
  `, [schemas])).rows;
  const enums = (await client.query(`
    SELECT n.nspname AS schema, t.typname AS name,
      ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) AS labels
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = ANY($1::text[]) AND t.typtype = 'e'
    ORDER BY n.nspname COLLATE "C", t.typname COLLATE "C"
  `, [schemas])).rows;
  const collations = (await client.query(`
    SELECT n.nspname AS schema, c.collname AS name, c.collprovider AS provider,
      c.collisdeterministic AS deterministic, c.collencoding AS encoding,
      c.collcollate AS collate, c.collctype AS ctype, c.colllocale AS locale,
      c.collversion AS version FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
    WHERE n.nspname = ANY($1::text[])
    ORDER BY n.nspname COLLATE "C", c.collname COLLATE "C"
  `, [schemas])).rows;
  const extensions = (await client.query(`SELECT e.extname AS name, e.extversion AS version,
    n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    ORDER BY e.extname COLLATE "C"`)).rows;
  return { format: 1, schemas, tables, sequences, objects, routines, triggers, enums, collations, extensions };
}

export function checkPostgresSnapshot(snapshot) {
  const errors = [];
  for (const [name, table] of Object.entries(snapshot.tables)) {
    for (const fk of table.relationships) {
      if (fk.orphan_count !== '0') errors.push(`${name}: orphaned relationship ${fk.name}`);
    }
    for (const index of table.indexes) {
      if (!index.valid || !index.ready) errors.push(`${name}: invalid index ${index.name}`);
    }
    for (const constraint of table.constraints) {
      if (!constraint.validated) errors.push(`${name}: unvalidated constraint ${constraint.name}`);
    }
  }
  for (const [name, sequence] of Object.entries(snapshot.sequences)) {
    if (!sequence.next_value_safe) errors.push(`${name}: next sequence value would conflict or overflow`);
  }
  return errors;
}

export function comparePostgresSnapshots(expected, actual) {
  const errors = [...checkPostgresSnapshot(expected), ...checkPostgresSnapshot(actual)];
  const tableResults = [];
  for (const name of [...new Set([...Object.keys(expected.tables), ...Object.keys(actual.tables)])].sort()) {
    const source = expected.tables[name];
    const target = actual.tables[name];
    const equal = Boolean(source && target && JSON.stringify(source) === JSON.stringify(target));
    tableResults.push({ table: name, expected_count: source?.count ?? null, actual_count: target?.count ?? null,
      full_row_fingerprint_match: Boolean(source && target && source.sha256 === target.sha256),
      status: equal ? 'Completed' : 'Blocked' });
    if (!equal) errors.push(`${name}: restored data, columns, indexes or constraints differ`);
  }
  if (JSON.stringify(expected.schemas) !== JSON.stringify(actual.schemas)) errors.push('Database schemas differ.');
  if (JSON.stringify(expected.sequences) !== JSON.stringify(actual.sequences)) errors.push('Sequence definitions or state differ.');
  if (JSON.stringify(expected.objects) !== JSON.stringify(actual.objects)) errors.push('Views or foreign tables differ.');
  for (const key of ['routines', 'triggers', 'enums', 'collations', 'extensions']) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) errors.push(`${key} differ.`);
  }
  return { status: errors.length === 0 ? 'Completed' : 'Blocked', tables: tableResults, errors };
}
