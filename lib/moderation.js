'use strict';

const BAN_JUDGED = 3;
const BAN_MIN_RATINGS = 5;
const BAN_MIN_AVG = 2.5;

function isBanned(rating) {
  if (!rating) return false;
  return rating.judged >= BAN_JUDGED || (rating.count >= BAN_MIN_RATINGS && rating.sum / rating.count < BAN_MIN_AVG);
}

module.exports = { BAN_JUDGED, BAN_MIN_RATINGS, BAN_MIN_AVG, isBanned };
