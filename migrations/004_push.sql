-- Notifications (Web Push).

-- Réglages internes générés automatiquement (clés VAPID du serveur).
CREATE TABLE app_settings (
    key    text PRIMARY KEY,
    value  text NOT NULL
);

-- Abonnement d'un navigateur aux notifications. Lié à l'appareil :
-- un appareil révoqué ne reçoit plus rien.
CREATE TABLE push_subscriptions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    endpoint    text NOT NULL UNIQUE CHECK (char_length(endpoint) <= 1000),
    p256dh      text NOT NULL,
    auth        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_device ON push_subscriptions (device_id);
