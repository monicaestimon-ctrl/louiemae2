import { describe, expect, it } from 'vitest';
import { replaceCollage } from './editorShared';

describe('replaceCollage', () => {
  it('keeps other id-less collages that share a title', () => {
    const a = { title: 'New collage', els: [1] };
    const b = { title: 'New collage', els: [2] };
    const saved = { id: 'n1', title: 'New collage', els: [3] };
    expect(replaceCollage([a, b], saved)).toEqual([saved, a, b]);
  });
  it('replaces the legacy object it was opened from, and the previous copy by id', () => {
    const legacy = { title: 'Den', els: [] };
    const other = { title: 'Den', els: [9] };
    const first = { id: 'h1', title: 'Den', els: [1] };
    const second = { id: 'h1', title: 'Den', els: [2] };
    const once = replaceCollage([legacy, other], first, legacy);
    expect(once).toEqual([first, other]);
    expect(replaceCollage(once, second, legacy)).toEqual([second, other]);
  });
});
