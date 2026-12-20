import type {Document} from '@langchain/core/documents';

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Use the Renma discovery example's BM25 parameters and tokenization, indexing
// the Markdown filename and body in place of the catalog's descriptive fields.
export function buildBM25(documents: Document[]) {
  const postings = new Map<string, Map<number, number>>();
  const lengths = documents.map(({metadata, pageContent}, i) => {
    const tokens = words(`${metadata.filename ?? ''} ${pageContent}`);
    for (const token of tokens) {
      let counts = postings.get(token);
      if (!counts) {
        counts = new Map();
        postings.set(token, counts);
      }
      counts.set(i, (counts.get(i) ?? 0) + 1);
    }
    return tokens.length;
  });
  const average = lengths.reduce((sum, length) => sum + length, 0) / lengths.length || 1;

  return (query: string, limit: number) => {
    const scores = new Float64Array(documents.length);
    for (const term of new Set(words(query))) {
      const counts = postings.get(term);
      if (!counts) continue;
      const idf = Math.log(1 + (documents.length - counts.size + 0.5) / (counts.size + 0.5));
      for (const [i, tf] of counts) {
        scores[i] += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * lengths[i]) / average));
      }
    }
    return documents
      .map((doc, i) => ({doc, score: scores[i]}))
      .filter(({score}) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({doc}) => doc);
  };
}

export const PRESERVED_HITS = 10;

// Each list gets one vote per chunk. LangChain returns new Document objects,
// so identity must include the source and content, not object references.
export function fuseResults(primary: Document[], secondary: Document[], lexical: Document[]): Document[] {
  const entries = new Map<string, {doc: Document; score: number}>();
  const leading = new Set<string>();
  for (const list of [primary, secondary, lexical]) {
    const seen = new Set<string>();
    for (const [rank, doc] of list.entries()) {
      const key = JSON.stringify([doc.metadata.relativePath, doc.pageContent]);
      if (list === primary && rank < PRESERVED_HITS) leading.add(key);
      if (seen.has(key) || leading.has(key)) continue;
      seen.add(key);
      const entry = entries.get(key) ?? {doc, score: 0};
      entry.score += 1 / (60 + rank + 1);
      entries.set(key, entry);
    }
  }
  const tail = [...entries.values()].sort((a, b) => b.score - a.score);
  return [...primary.slice(0, PRESERVED_HITS), ...tail.map(({doc}) => doc)].slice(0, primary.length);
}
