-- Plusieurs familles par installation, composition libre (adultes et enfants).

-- Jusqu'à 12 membres par famille (la limite exacte est appliquée par l'application).
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_position_check;
ALTER TABLE profiles ADD CONSTRAINT profiles_position_check CHECK (position BETWEEN 1 AND 12);

-- Adulte ou enfant. Les profils existants sont considérés comme adultes.
ALTER TABLE profiles ADD COLUMN kind text NOT NULL DEFAULT 'adult' CHECK (kind IN ('adult', 'child'));
