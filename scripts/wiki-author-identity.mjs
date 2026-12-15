const normalized = name => name.normalize('NFKC').trim().toLowerCase();

// The author categories redirect the space spellings to these public credits.
const identities = [
  { name: 'delta_judgment', alias: 'Delta judgment', url: 'https://yume.wiki/Delta_judgment' },
  { name: 'Trombone_Renegade', alias: 'Trombone Renegade', url: 'https://yume.wiki/Trombone_Renegade' }
];
const byName = new Map(identities.flatMap(identity =>
  [identity.name, identity.alias].map(name => [normalized(name), identity])));

export const wikiAuthorIdentity = name => byName.get(normalized(name));
export const wikiAuthorKey = name => normalized(wikiAuthorIdentity(name)?.name ?? name);
