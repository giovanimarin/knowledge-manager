ALTER TABLE km.channel_media_usage
 ADD COLUMN units integer NOT NULL DEFAULT 1 CHECK(units>0),
 ADD COLUMN unit_type text NOT NULL DEFAULT 'files'
   CHECK(unit_type IN ('files','pages','images','milliseconds_audio'));
ALTER TABLE km.channel_delivery_attempts
 ADD COLUMN transferred_bytes integer NOT NULL DEFAULT 0 CHECK(transferred_bytes>=0);
