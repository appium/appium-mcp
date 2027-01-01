import assert from 'node:assert/strict';
import {test} from 'node:test';

import {checkLocator} from './check-locator.mjs';

const strategy = "'-ios predicate string'";
const template = '`${PREDICATE_SEARCH}:type == "Cell"`';

await test('preserves strategy and template values across quoting and parentheses', () => {
  assert.equal(checkLocator(strategy, '("-ios predicate string")'), 'accepted');
  assert.equal(checkLocator(template, '(`${ PREDICATE_SEARCH }:type == "Cell"`)'), 'accepted');
  assert.equal(checkLocator(strategy, "'-ios class chain'"), 'value');
  assert.equal(checkLocator(template, template.replace('Cell', 'Button')), 'value');
});

await test('rejects extra syntax, comments, substitutions and executable expressions', () => {
  for (const value of [
    strategy + '; run()',
    strategy + ', extra = run()',
    strategy + ' /*x*/',
    '(' + strategy,
    'read()',
    'tag' + template,
    '(run(), ' + strategy + ')',
    template.replace('PREDICATE_SEARCH', 'other'),
    template.replace('PREDICATE_SEARCH', 'run()'),
    template.replace('Cell', '${run()}'),
    template + ' as string',
  ]) {
    assert.equal(checkLocator(value.includes('`') ? template : strategy, value), 'syntax');
  }
});
