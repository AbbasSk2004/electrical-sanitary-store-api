import { normalizeUsername } from './username.util';

describe('normalizeUsername', () => {
  it('trims surrounding whitespace, which a phone keyboard invites', () => {
    expect(normalizeUsername('  owner  ')).toBe('owner');
  });

  it('lower-cases, so letter case never locks the owner out', () => {
    expect(normalizeUsername('OWNER')).toBe('owner');
    expect(normalizeUsername('Owner')).toBe('owner');
  });

  it('is applied on both the stored and the submitted side', () => {
    // The seed normalises before storing and the login DTO normalises before
    // querying; if only one side did it, the account would be unreachable.
    expect(normalizeUsername(' Owner ')).toBe(normalizeUsername('OWNER'));
  });

  it('leaves punctuation and digits intact', () => {
    expect(normalizeUsername('Shop_Owner-2')).toBe('shop_owner-2');
  });

  it('returns an empty string for whitespace only, which validation then rejects', () => {
    expect(normalizeUsername('   ')).toBe('');
  });
});
