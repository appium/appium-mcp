import type {Document} from '@langchain/core/documents';

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/can['’]t/g, 'cannot')
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  );
}

function singular(word: string) {
  return word.replace(/s$/, '');
}

function key(doc: Document) {
  return JSON.stringify([doc.metadata.relativePath, doc.pageContent]);
}

// Adjacent chunks can split a command description from its argument table.
function continues(previous: Document, doc: Document): boolean {
  const {relativePath, headerPath} = doc.metadata;
  if (!relativePath || previous.metadata.relativePath !== relativePath || typeof headerPath !== 'string') {
    return false;
  }
  const parent = headerPath.split(' > ').slice(0, -1).join(' > ');
  return Boolean(parent) && previous.pageContent.split('\n').includes(parent);
}

/** A corpus-local lexical index, built once alongside the in-memory vectors. */
export class SupportingChunks {
  private readonly frequency = new Map<string, number>();
  private readonly parents = new Map<string, Document>();
  private readonly entries;

  constructor(documents: Document[]) {
    this.entries = documents.map((doc, i) => {
      const terms = new Set(words(doc.pageContent));
      for (const term of terms) {
        this.frequency.set(term, (this.frequency.get(term) ?? 0) + 1);
      }
      if (i > 0 && continues(documents[i - 1], doc)) {
        this.parents.set(key(doc), documents[i - 1]);
      }
      const {filename, headerPath} = doc.metadata;
      return {
        doc,
        terms,
        filename: words(typeof filename === 'string' ? filename.replace(/\.md$/i, '') : '').map(singular),
        heading: words(typeof headerPath === 'string' ? headerPath : '').join(' '),
      };
    });
  }

  private lexicalMatch(query: string): Document | undefined {
    // Limit lexical work for long pasted queries. Dense retrieval still sees the full text.
    const tokens = words(query).slice(0, 64);
    const terms = [...new Set(tokens)];
    const names = new Set(terms.map(singular));
    const count = this.entries.length;
    const frequency = (term: string) => this.frequency.get(term) ?? count;
    // Require a distinctive phrase in a heading or a filename match backed by
    // a rare body term. Common phrases like "how to" alone are weak evidence.
    const pairs = [];
    for (let i = 1; i < tokens.length; i++) {
      if (Math.max(frequency(tokens[i - 1]), frequency(tokens[i])) < count * 0.15) {
        pairs.push(` ${tokens[i - 1]} ${tokens[i]} `);
      }
    }
    const rare = terms.filter((word) => frequency(word) <= count * 0.02);
    let best: Document | undefined;
    let bestScore = 0;
    for (const entry of this.entries) {
      const named = entry.filename.some((word) => names.has(word)) && rare.some((word) => entry.terms.has(word));
      if (!named && !pairs.some((pair) => ` ${entry.heading} `.includes(pair))) {
        continue;
      }
      let score = 0;
      for (const term of terms) {
        if (entry.terms.has(term)) {
          score += Math.log(count / frequency(term));
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = entry.doc;
      }
    }
    return best;
  }

  // Preserve the leading semantic hits and the requested response budget.
  augment(query: string, ranked: Document[]): Document[] {
    if (ranked.length <= 5) {
      return ranked;
    }
    const result = ranked.slice(0, 5);
    const promoted = new Set<string>();
    for (const doc of [this.lexicalMatch(query), this.parents.get(key(ranked[0]))]) {
      if (doc && !result.some((hit) => key(hit) === key(doc))) {
        promoted.add(key(doc));
        result.push(doc);
      }
    }
    if (!promoted.size) {
      return ranked;
    }
    for (const doc of ranked.slice(5)) {
      if (!promoted.delete(key(doc))) {
        result.push(doc);
      }
    }
    return result.slice(0, ranked.length);
  }
}
