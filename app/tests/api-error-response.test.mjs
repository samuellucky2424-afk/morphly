import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../../api/[...route].ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function load(handleApiRoute, logged) {
  const context = vm.createContext({
    exports: {}, require: () => ({ handleApiRoute }), console: { error: (...args) => logged.push(args) },
  });
  vm.runInContext(compiled, context);
  return context.exports.default;
}

function response(headersSent = false) {
  return {
    headersSent, ended: false,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = JSON.stringify(value); return this; },
    end() { this.ended = true; },
  };
}

test('an unexpected API failure is logged but its message and stack are not returned', async () => {
  const logged = [];
  const handler = load(async () => { throw new Error('secret internal detail'); }, logged);
  const res = response();
  await handler({}, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body, '{"error":"Internal server error"}');
  assert.match(String(logged[0][1].message), /secret internal detail/);
});

test('a failure after streaming started closes the response instead of writing JSON', async () => {
  const handler = load(async () => { throw new Error('late'); }, []);
  const res = response(true);
  await handler({}, res);
  assert.equal(res.ended, true);
  assert.equal(res.body, undefined);
});
