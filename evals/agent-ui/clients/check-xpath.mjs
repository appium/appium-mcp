import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';

import xpath from 'xpath';

// Only the pinned row's pure conjunctions commute. Preserve axes, predicate order,
// multiplicity, literal contents and node types. Never evaluate untrusted XPath.
function terms(node) {
  return node instanceof xpath.AndOperation ? [...terms(node.lhs), ...terms(node.rhs)] : [node];
}

function equivalent(expected, actual) {
  if (isDeepStrictEqual(expected, actual)) {
    return true;
  }
  if (
    !expected ||
    !actual ||
    typeof expected !== 'object' ||
    Object.getPrototypeOf(expected) !== Object.getPrototypeOf(actual)
  ) {
    return false;
  }
  if (expected instanceof xpath.AndOperation) {
    const remaining = terms(actual);
    for (const term of terms(expected)) {
      const index = remaining.findIndex((other) => equivalent(term, other));
      if (index < 0) {
        return false;
      }
      remaining.splice(index, 1);
    }
    return !remaining.length;
  }
  return (
    isDeepStrictEqual(Object.keys(expected), Object.keys(actual)) &&
    Object.keys(expected).every((key) => equivalent(expected[key], actual[key]))
  );
}

const [expected, proposal] = JSON.parse(readFileSync(0, 'utf8'));
const trusted = new xpath.XPathParser().parse(expected);
try {
  const actual = new xpath.XPathParser().parse(proposal);
  if (!equivalent(trusted, actual)) {
    process.stdout.write('value');
    process.exitCode = 1;
  }
} catch {
  process.stdout.write('syntax');
  process.exitCode = 1;
}
