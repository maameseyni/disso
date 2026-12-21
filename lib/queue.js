'use strict';

/**
 * Prend le premier candidat d'une autre personne.
 * Les doublons du même compte restent dans la file, devant les suivants.
 * Les sockets morts sont retirés.
 */
function pullPartner(queue, selfId) {
  const skipped = [];
  let partner = null;
  while (queue.length && !partner) {
    const candidate = queue.shift();
    const live = candidate.readyState === 1 && candidate.c && candidate.c.state === 'queued' && candidate.c.userId;
    if (!live) continue;
    if (candidate.c.userId === selfId) {
      skipped.push(candidate);
      continue;
    }
    partner = candidate;
  }
  if (skipped.length) queue.unshift(...skipped);
  return partner;
}

module.exports = { pullPartner };
