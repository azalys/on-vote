-- Relances (🔔) d'un membre qui n'a pas encore fait sa proposition ou voté.
CREATE TABLE poll_reminders (
    poll_id     uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    profile_id  uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    sent_at     timestamptz NOT NULL DEFAULT now(),
    sent_by     uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    PRIMARY KEY (poll_id, profile_id)
);
