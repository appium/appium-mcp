import {readFileSync} from 'node:fs';

import ts from 'typescript';

function parse(source) {
  const file = ts.createSourceFile('test.mjs', source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) {
    return;
  }
  // Preserve operators, arguments and statement boundaries. Ignore quotes and optional semicolons.
  function shape(node) {
    const children = node.getChildren(file).filter((child) => child.kind !== ts.SyntaxKind.SemicolonToken);
    return [node.kind, children.length ? children.map(shape) : (node.text ?? node.getText(file))];
  }
  return JSON.stringify(shape(file));
}

const [expected, proposal] = JSON.parse(readFileSync(0, 'utf8'));
const actual = parse(proposal);
if (!actual || actual !== parse(expected)) {
  process.stdout.write(actual ? 'lookup' : 'syntax');
  process.exitCode = 1;
}
