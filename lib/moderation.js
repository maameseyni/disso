'use strict';

// Au moins 3 « jugé·e », et au moins 15 % des notes : quelqu'un qui aide beaucoup n'est pas exclu pour 3 retours.
const BAN_JUDGED = 3;
const BAN_JUDGED_SHARE = 0.15;
const BAN_MIN_RATINGS = 5;
const BAN_MIN_AVG = 2.5;

function isBanned(rating) {
  if (!rating) return false;
  const judged = rating.judged >= BAN_JUDGED && rating.judged / rating.count >= BAN_JUDGED_SHARE;
  return judged || (rating.count >= BAN_MIN_RATINGS && rating.sum / rating.count < BAN_MIN_AVG);
}

module.exports = { BAN_JUDGED, BAN_JUDGED_SHARE, BAN_MIN_RATINGS, BAN_MIN_AVG, isBanned };
