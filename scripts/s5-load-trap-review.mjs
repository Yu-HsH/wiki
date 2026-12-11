// Disposable DB78 experiment only. Caller verifies the isolated DB and catalog,
// opens a transaction, and sets LOCAL ROLE ink_product_owner for each fragment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const names = {
  choices: 'ink_product_engine.ink_s4_trap_choices_v1',
  auto: 'ink_product_engine.ink_s5_phase1_auto_execute_v1',
  phase2: 'ink_product_engine.ink_s5_phase2_trap_v1',
};
const firstName = 'ink_product_engine.s5_ci_first_trap_option_v1';
const firstSignature = firstName + '(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamp with time zone)';
const source = readFileSync(new URL('../supabase/migrations/20261120024414_group_items_s5.sql', import.meta.url), 'utf8');
const lf = text => text.replaceAll('\r\n', '\n');

// The existing-mode sections are pg_get_functiondef output. Compare even
// whitespace except line endings. Cross-check the fresh install in --self-check.
function reviewedDefinition(key) {
  const header = 'CREATE OR REPLACE FUNCTION ' + names[key] + '(';
  assert.equal(source.split(header).length, 2);
  const start = source.indexOf(header);
  const stop = source.indexOf('$pr63_stmt_', start);
  assert.ok(stop > start && source.slice(start, stop).endsWith('$function$'));
  return source.slice(start, stop) + '\n';
}
const reviewed = Object.fromEntries(Object.keys(names).map(key => [key, reviewedDefinition(key)]));
function once(text, before, after) {
  assert.equal(text.split(before).length, 2, 'Expected one reviewed SQL fragment');
  return text.replace(before, () => after);
}

// The migration mixes LF headers with CRLF bodies. Keep the exact source bytes
// even if psql processes a newline before passing the statement to the server.
function ddl(definition) {
  const tag = '$s5_trap_source$';
  const marker = '__S5_TRAP_CR__';
  assert.ok(!definition.includes(marker) && !definition.includes(tag));
  return 'DO $s5_trap_ddl$ BEGIN EXECUTE pg_catalog.replace(' + tag +
    definition.replaceAll('\r', marker) + tag + ", '" + marker + "', pg_catalog.chr(13)); END $s5_trap_ddl$;";
}

function definitions({ choices, auto, phase2 }) {
  for (const [key, raw] of Object.entries({ choices, auto, phase2 })) {
    assert.equal(typeof raw, 'string');
    assert.ok(lf(raw) === lf(reviewed[key]), 'Unexpected DB78 source for ' + key);
  }
  const renamed = once(choices, 'CREATE OR REPLACE FUNCTION ' + names.choices, 'CREATE FUNCTION ' + firstName);
  const exits = 'ink_product.course_exits(p_session,m.current_page_id,m.current_revision_id)';
  const first = once(renamed, 'CROSS JOIN LATERAL ' + exits + ' link(destination)',
    'CROSS JOIN LATERAL (SELECT x.destination FROM ' + exits +
    ' AS x(destination) ORDER BY x.destination LIMIT 1) link(destination)');
  const fastAuto = once(auto, 'options:=' + names.choices + '(', 'options:=' + firstName + '(');

  // Never search for a different destination if the original first link is
  // blocked. The unchanged install checks handle censor, seal and prior traps.
  const begin = phase2.indexOf('  v_options := ' + names.choices + '(');
  const end = phase2.indexOf('  IF v_destination IS NULL THEN RETURN');
  assert.ok(begin > 0 && end > begin);
  const original = phase2.slice(begin, end);
  const nl = original.includes('\r\n') ? '\r\n' : '\n';
  const fast = [
    "  IF p_operation='trap_install' THEN",
    '    v_options := ' + firstName + '(p_session,p_member,v_target.participant_id,',
    "      (p_payload->>'grantId')::uuid,p_at);",
    "    IF (v_options->0->>'selectionToken')=(p_payload->>'selectionToken') THEN",
    "      v_destination := v_options->0->>'pageId';",
    '    END IF;',
    '  END IF;',
    '  IF v_destination IS NULL THEN',
    original + '  END IF;',
    '',
  ].join(nl);
  return { first, fastAuto, fastPhase2: once(phase2, original, fast) };
}

export function trapProbePlan({ choices, auto, phase2 }) {
  const { first, fastAuto, fastPhase2 } = definitions({ choices, auto, phase2 });
  const revoke = 'REVOKE ALL ON FUNCTION ' + firstSignature + ' FROM PUBLIC, anon, authenticated, service_role;';
  return {
    firstName,
    installSql: [ddl(first), revoke, ddl(fastAuto), ddl(fastPhase2)].join('\n'),
    restoreSql: [ddl(phase2), ddl(auto), 'DROP FUNCTION ' + firstSignature + ';'].join('\n'),
  };
}

function selfCheck() {
  const manifest = {};
  for (const [key, name] of Object.entries(names)) {
    const header = 'CREATE FUNCTION ' + name + '(';
    const chunks = source.split(header);
    assert.equal(chunks.length, 2);
    const freshBody = chunks[1].split('    AS $$')[1].split('$$$pr63_stmt_')[0];
    assert.equal(freshBody, reviewed[key].split('$function$')[1]);
    const md5 = createHash('md5').update(reviewed[key]).digest('hex');
    const entry = source.split('"name":"' + name.split('.')[1] + '","args":"')[1].split('}')[0];
    assert.ok(entry.includes('"md5":"' + md5 + '"'));
    manifest[key] = md5;
    assert.throws(() => trapProbePlan({ ...reviewed, [key]: reviewed[key] + ' ' }), /Unexpected DB78 source/);
  }
  for (const normalize of [text => text, lf, text => lf(text).replaceAll('\n', '\r\n')]) {
    const input = Object.fromEntries(Object.entries(reviewed).map(([key, text]) => [key, normalize(text)]));
    const { first, fastPhase2, fastAuto } = definitions(input);
    assert.ok(first.includes('ORDER BY x.destination LIMIT 1) link(destination)'));
    assert.equal(fastAuto.replace(firstName, names.choices), input.auto);
    const fallback = input.phase2.slice(input.phase2.indexOf('  v_options :='), input.phase2.indexOf('  IF v_destination IS NULL THEN RETURN'));
    assert.ok(fastPhase2.includes(fallback) && fallback.includes("p_at-interval '10 seconds'"));
    const { installSql, restoreSql } = trapProbePlan(input);
    const unpack = sql => sql.split('$s5_trap_source$').filter((_, i) => i % 2).map(raw => raw.replaceAll('__S5_TRAP_CR__', '\r'));
    assert.deepEqual(unpack(installSql), [first, fastAuto, fastPhase2]);
    assert.deepEqual(unpack(restoreSql), [input.phase2, input.auto]);
    assert.ok(!installSql.includes('\r') && !restoreSql.includes('\r'));
  }
  console.log(JSON.stringify({ verifiedMigrationDefinitions: manifest, lineEndingVariants: 3 }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2), ['--self-check']);
  selfCheck();
}
