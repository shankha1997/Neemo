import { describe, expect, it } from 'vitest';
import {
  countInTexts,
  countJsonMatches,
  countMatches,
  hasMatchFrom,
  jsonContains,
  lastMatchingChild,
  searchRegExp
} from '../src/renderer/components/workspace/network/searchText';

describe('request detail search', () => {
  it('matches literally and case-insensitively', () => {
    expect(countMatches('GetItemPackList getitempacklist GETITEMPACKLIST', 'ItemPack')).toBe(3);
    expect(countMatches('price: $1.50 (approx.)', '$1.50 (')).toBe(1);
    expect(countMatches('a.b', '.')).toBe(1);
    expect(searchRegExp('   ')).toBeNull();
    expect(countMatches('anything', '')).toBe(0);
  });

  it('does not let a match span separate fields', () => {
    expect(countInTexts(['content-type', 'application/json'], 'typeapp')).toBe(0);
    expect(countInTexts(['content-type', 'application/json', undefined, false], 'json')).toBe(1);
  });

  it('counts JSON keys and values the way the tree shows them', () => {
    const data = { response_code: 1, response_message: 'Success', data: [{ sku: 'A1', name: 'Paint', active: true, note: null }] };
    expect(countJsonMatches(data, 'response')).toBe(2); // two keys
    expect(countJsonMatches(data, 'success')).toBe(1);
    expect(countJsonMatches(data, 'true')).toBe(1);
    expect(countJsonMatches(data, 'null')).toBe(1);
    expect(countJsonMatches(data, '"Success"')).toBe(0); // strings are shown without their quotes in the tree
    expect(countJsonMatches(['x', 'y'], '0')).toBe(0); // array indexes are not shown
  });

  it('finds which child to reveal in collapsed JSON', () => {
    const data = { a: 1, b: { deep: { needle: 'x' } }, c: [1, 2], d: 'needle' };
    expect(lastMatchingChild(data, 'needle')).toBe(3);
    expect(lastMatchingChild(data.b, 'needle')).toBe(0);
    expect(lastMatchingChild(data, 'absent')).toBe(-1);
    expect(jsonContains(data.c, '2')).toBe(true);
  });

  it('caps counts for huge bodies', () => {
    expect(countMatches('a'.repeat(5000), 'a')).toBe(1000);
    expect(countInTexts(['a'.repeat(800), 'a'.repeat(800)], 'a')).toBe(1000);
  });

  it('detects matches past a clip point', () => {
    const text = `${'x'.repeat(100)}needle`;
    expect(hasMatchFrom(text, 'needle', 50)).toBe(true);
    expect(hasMatchFrom(text, 'needle', 101)).toBe(true); // straddles the clip point
    expect(hasMatchFrom(text, 'needle', 107)).toBe(false);
  });
});
