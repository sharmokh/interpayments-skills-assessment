import { ResponseCache } from './responseCache';

describe('ResponseCache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the value until the ttl is up', () => {
    const cache = new ResponseCache<string>(1000);
    cache.set('a', 'first');

    jest.advanceTimersByTime(999);
    expect(cache.get('a')).toBe('first');

    jest.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('restarts the ttl when a key is set again', () => {
    const cache = new ResponseCache<string>(1000);
    cache.set('a', 'first');
    jest.advanceTimersByTime(600);
    cache.set('a', 'second');
    jest.advanceTimersByTime(600);

    expect(cache.get('a')).toBe('second');
  });

  it('drops every entry on clear', () => {
    const cache = new ResponseCache<string>(1000);
    cache.set('a', 'first');
    cache.set('b', 'second');

    cache.clear();

    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBeUndefined();
  });

  it('drops only matching entries on deleteByPrefix', () => {
    const cache = new ResponseCache<string>(1000);
    cache.set('m1:page=1', 'm1-p1');
    cache.set('m1:page=2', 'm1-p2');
    cache.set('m2:page=1', 'm2-p1');

    cache.deleteByPrefix('m1:');

    expect(cache.get('m1:page=1')).toBeUndefined();
    expect(cache.get('m1:page=2')).toBeUndefined();
    expect(cache.get('m2:page=1')).toBe('m2-p1');
  });
});
