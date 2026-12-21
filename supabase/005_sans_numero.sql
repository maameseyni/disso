-- Plus de numéro : on se connecte avec un code Disso (DISSO-XXXX-XXXX).
-- users.phone_hash garde désormais l'empreinte du code, jamais le code lui-même.
-- Les numéros chiffrés et leurs empreintes sont effacés ; les anciens comptes
-- reçoivent une empreinte au hasard et créent leur code depuis « Mon code ».
update users
set phone_enc = null,
    phone_hash = 'ancien:' || md5(random()::text || id::text || clock_timestamp()::text)
where phone_hash not like 'ancien:%' and phone_enc is not null;
delete from otp_challenges;
