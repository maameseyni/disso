-- Ménage : plus de SMS ni de numéro dans Disso.
-- À appliquer APRÈS la mise en ligne du serveur qui n'utilise plus ces objets.
-- La table des codes SMS est vide, la colonne des numéros chiffrés aussi.

drop table if exists otp_challenges;
alter table users drop column if exists phone_enc;
