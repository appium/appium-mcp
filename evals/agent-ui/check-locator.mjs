import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import ts from 'typescript';

// Parse one expression. Only the strategy literal and a single reference to
// the pinned strategy constant can cross the execution boundary.
function locator(source) {
  const file = ts.createSourceFile('locator.ts', 'const x = ' + source, ts.ScriptTarget.Latest, true);
  const [statement] = file.statements;
  if (file.parseDiagnostics.length || file.statements.length !== 1 || !ts.isVariableStatement(statement)) {
    return;
  }
  let node = statement.declarationList.declarations[0]?.initializer;
  if (!node || node.getText(file) !== source || source.includes('/*') || source.includes('//')) {
    return;
  }
  while (ts.isParenthesizedExpression(node)) {
    node = node.expression;
  }
  if (ts.isStringLiteral(node)) {
    return {kind: 'strategy', value: node.text};
  }
  if (ts.isTemplateExpression(node) && node.head.text === '' && node.templateSpans.length === 1) {
    const [{expression, literal}] = node.templateSpans;
    if (ts.isIdentifier(expression) && expression.text === 'PREDICATE_SEARCH') {
      return {kind: 'predicate', value: literal.text};
    }
  }
}

export function checkLocator(expected, candidate) {
  const trusted = locator(expected);
  if (!trusted) {
    throw new Error('Unsupported fixture');
  }
  const actual = locator(candidate);
  if (actual?.kind !== trusted.kind) {
    return 'syntax';
  }
  return actual.value === trusted.value ? 'accepted' : 'value';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [expected, candidate] = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(checkLocator(expected, candidate));
}
