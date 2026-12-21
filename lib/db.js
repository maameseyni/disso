'use strict';

function create() {
  // DB=memory : pour tester en local sans toucher à Supabase (jamais en production)
  const forceMemory = process.env.DB === 'memory' && process.env.NODE_ENV !== 'production';
  if (process.env.SUPABASE_URL && !forceMemory) return require('./db-supabase').create();
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SUPABASE_URL est obligatoire en production.');
  }
  console.warn('Développement sans Supabase : les comptes restent en mémoire et disparaissent à l\'arrêt.');
  return require('./db-memory').create();
}

module.exports = { create };
