-- Nouveau déroulement d'un vote :
--   1. propositions : chacun choisit UNE idée (réserve, dans les thèmes du vote)
--      ou en écrit une, puis se déclare prêt ;
--   2. vote : quand tout le monde est prêt, les propositions sont dévoilées et
--      chacun évalue celles des autres (pas la sienne) ;
--   3. résultat.

ALTER TABLE polls ADD COLUMN themes text[] NOT NULL DEFAULT '{}';
ALTER TABLE polls ADD COLUMN voting_started_at timestamptz;
-- Les votes créés avant ce changement étaient déjà en phase de vote.
UPDATE polls SET voting_started_at = created_at;

-- Auteurs d'une proposition (plusieurs si deux personnes ont proposé la même chose).
ALTER TABLE poll_options ADD COLUMN proposed_by uuid[] NOT NULL DEFAULT '{}';

-- Proposition de chaque membre pendant la phase 1 (secrète jusqu'au vote).
CREATE TABLE poll_submissions (
    poll_id     uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    profile_id  uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
    url         text,
    idea_id     uuid REFERENCES ideas(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (poll_id, profile_id)
);
