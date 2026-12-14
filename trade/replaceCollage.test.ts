import { describe, expect, it } from 'vitest';
import { replaceCollage } from './editorShared';
import { withCollageIds } from './collageIds';

describe('replaceCollage', () => {
  it('keeps other id-less collages that share a title', () => {
    const a = { title: 'New collage', els: [1] };
    const b = { title: 'New collage', els: [2] };
    const saved = { id: 'n1', title: 'New collage', els: [3] };
    expect(replaceCollage([a, b], saved)).toEqual([saved, a, b]);
  });
  it('replaces a normalised legacy collage by its derived id, leaving same-title siblings', () => {
    const list = withCollageIds([{ title: 'Den', els: [] }, { title: 'Den', els: [9] }]);
    const edited = { ...list[0], els: [1] };
    expect(replaceCollage(list, edited)).toEqual([edited, list[1]]);
    expect(replaceCollage(replaceCollage(list, edited), { ...edited, els: [2] })).toHaveLength(2);
  });
  it('a new collage never removes an existing one', () => {
    const list = withCollageIds([{ title: 'New collage', els: [] }]);
    expect(replaceCollage(list, { id: 'fresh', title: 'New collage', els: [] })).toHaveLength(2);
  });
});
