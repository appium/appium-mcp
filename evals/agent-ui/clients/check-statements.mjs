import {readFileSync} from 'node:fs';

import ts from 'typescript';

// Reduce a straight-line WDIO test to its ordered calls. Never evaluate source.
function parse(source) {
  const file = ts.createSourceFile('test.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (file.parseDiagnostics.length) {
    return;
  }
  const locals = new Map();
  const operations = [];
  const used = new Set();
  function expression(node) {
    if (ts.isParenthesizedExpression(node)) {
      return expression(node.expression);
    }
    if (ts.isStringLiteralLike(node)) {
      return ['string', node.text];
    }
    if (ts.isIdentifier(node)) {
      if (locals.has(node.text)) {
        used.add(node.text);
        return locals.get(node.text);
      }
      if (node.text === 'driver' || node.text === 'assert') {
        return node.text;
      }
    }
    if (ts.isAwaitExpression(node)) {
      const value = expression(node.expression);
      return value.element ? value : ['await', value];
    }
    if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      !node.typeArguments &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken
    ) {
      const receiver = expression(node.expression.expression);
      const method = node.expression.name.text;
      const args = node.arguments.map(expression);
      if (receiver === 'driver' && method === '$') {
        operations.push(['lookup', ...args]);
        return {element: operations.length};
      }
      if (receiver === 'assert' && (method === 'strictEqual' || method === 'equal')) {
        if (args.length === 3 && args[2][0] === 'string') {
          args.pop();
        }
        if (args[0]?.[0] === 'string') {
          args.reverse();
        }
        return ['equal', ...args];
      }
      if (receiver.element && (method === 'click' || method === 'getText')) {
        operations.push([method, receiver, ...args]);
        return method;
      }
    }
    throw new Error('Unsupported expression');
  }
  try {
    for (const statement of file.statements) {
      if (ts.isExpressionStatement(statement)) {
        operations.push(['statement', expression(statement.expression)]);
      } else if (
        ts.isVariableStatement(statement) &&
        !statement.modifiers &&
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
        statement.declarationList.declarations.length === 1
      ) {
        const decl = statement.declarationList.declarations[0];
        if (
          !ts.isIdentifier(decl.name) ||
          decl.type ||
          !decl.initializer ||
          ['driver', 'assert'].includes(decl.name.text) ||
          locals.has(decl.name.text)
        ) {
          return false;
        }
        locals.set(decl.name.text, expression(decl.initializer));
      } else {
        return false;
      }
    }
    return locals.size === used.size && JSON.stringify(operations);
  } catch {
    return false;
  }
}

const [expected, proposal] = JSON.parse(readFileSync(0, 'utf8'));
const actual = parse(proposal);
if (!actual || actual !== parse(expected)) {
  process.stdout.write(actual === undefined ? 'syntax' : 'lookup');
  process.exitCode = 1;
}
