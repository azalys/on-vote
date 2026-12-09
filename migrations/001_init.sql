-- On vote ? — schéma initial
-- Toutes les données sont rattachées à une famille. Les jetons (session,
-- invitation, code de récupération, code de transfert) ne sont jamais
-- stockés en clair : seule leur empreinte SHA-256 est conservée.
-- gen_random_uuid() est intégré à PostgreSQL depuis la version 13.

CREATE TABLE families (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    recovery_hash      text NOT NULL UNIQUE,
    created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    position    smallint NOT NULL CHECK (position BETWEEN 1 AND 4),
    name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 30),
    is_admin    boolean NOT NULL DEFAULT false,
    UNIQUE (family_id, position),
    UNIQUE (family_id, name)
);
-- Un seul administrateur par famille.
CREATE UNIQUE INDEX profiles_one_admin ON profiles (family_id) WHERE is_admin;

-- Une ligne par appareil (navigateur) associé à un profil.
CREATE TABLE devices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    profile_id    uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    token_hash    text NOT NULL UNIQUE,
    user_agent    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    revoked_at    timestamptz
);
-- Au plus un appareil actif par profil, donc quatre au maximum par famille.
CREATE UNIQUE INDEX devices_one_active_per_profile ON devices (profile_id) WHERE revoked_at IS NULL;

CREATE TABLE invitations (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    profile_id    uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    token_hash    text NOT NULL UNIQUE,
    created_by    uuid NOT NULL REFERENCES profiles(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL,
    used_at       timestamptz,
    used_by_device uuid REFERENCES devices(id),
    revoked_at    timestamptz
);
-- Une seule invitation en attente par profil : en régénérer une invalide l'ancienne.
CREATE UNIQUE INDEX invitations_one_pending_per_profile
    ON invitations (profile_id) WHERE used_at IS NULL AND revoked_at IS NULL;

-- Codes courts pour transférer la session d'un navigateur vers l'app
-- installée sur l'écran d'accueil (utile sur iPhone, où le raccourci peut
-- ne pas partager les cookies de Safari).
CREATE TABLE transfer_codes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    code_hash   text NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    used_at     timestamptz
);

CREATE TABLE ideas (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    category    text NOT NULL,
    url         text CHECK (url IS NULL OR char_length(url) <= 500),
    created_by  uuid NOT NULL REFERENCES profiles(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ideas_family ON ideas (family_id, created_at DESC);

CREATE TABLE polls (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id        uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    question         text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 120),
    created_by       uuid NOT NULL REFERENCES profiles(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    closed_at        timestamptz,
    closed_by        uuid REFERENCES profiles(id),   -- NULL = clôture automatique
    counted_profiles uuid[],                         -- bulletins complets comptés
    results          jsonb,                          -- classement figé à la clôture
    tied_option_ids  uuid[],                         -- options à égalité en tête
    winner_option_id uuid,                           -- NULL tant que le tirage n'est pas fait
    drawn_at         timestamptz,
    drawn_by         uuid REFERENCES profiles(id)
);
-- Un seul vote en cours par famille.
CREATE UNIQUE INDEX polls_one_open_per_family ON polls (family_id) WHERE closed_at IS NULL;
CREATE INDEX polls_family ON polls (family_id, created_at DESC);

CREATE TABLE poll_options (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    poll_id     uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
    url         text,
    idea_id     uuid REFERENCES ideas(id) ON DELETE SET NULL,
    added_by    uuid NOT NULL REFERENCES profiles(id),
    created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX poll_options_unique_label ON poll_options (poll_id, lower(label));

-- 2 = Carrément, 1 = Ça me va, 0 = Pas ce soir
CREATE TABLE answers (
    poll_id     uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    option_id   uuid NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
    profile_id  uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    value       smallint NOT NULL CHECK (value IN (0, 1, 2)),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (option_id, profile_id)
);
CREATE INDEX answers_poll ON answers (poll_id, profile_id);
