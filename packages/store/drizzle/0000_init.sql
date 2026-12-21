CREATE TABLE "canon_events" (
	"game_id" text NOT NULL,
	"seq" integer NOT NULL,
	"event_json" text NOT NULL,
	CONSTRAINT "canon_events_game_id_seq_pk" PRIMARY KEY("game_id","seq"),
	CONSTRAINT "canon_events_seq_positive" CHECK (seq > 0),
	CONSTRAINT "canon_events_event_json" CHECK ((event_json::json IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "command_receipts" (
	"game_id" text NOT NULL,
	"session_id" text NOT NULL,
	"command_id" text NOT NULL,
	"input_digest" text NOT NULL,
	"event_seq" integer NOT NULL,
	"turn" integer,
	"step_id" text,
	CONSTRAINT "command_receipts_game_id_session_id_command_id_pk" PRIMARY KEY("game_id","session_id","command_id"),
	CONSTRAINT "command_receipts_event_seq" UNIQUE("game_id","event_seq"),
	CONSTRAINT "command_receipts_command_id" CHECK (length(command_id) > 0),
	CONSTRAINT "command_receipts_turn_positive" CHECK (turn > 0),
	CONSTRAINT "command_receipts_step" CHECK ((turn IS NULL) = (step_id IS NULL))
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"checkpoint_json" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "games_id_format" CHECK (id ~ '^game_[a-f0-9]{32}$'),
	CONSTRAINT "games_checkpoint_json" CHECK ((checkpoint_json::json IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "hosted_command_receipts" (
	"game_id" text NOT NULL,
	"player_id" text NOT NULL,
	"command_id" text NOT NULL,
	"turn" integer NOT NULL,
	"input_digest" text NOT NULL,
	CONSTRAINT "hosted_command_receipts_game_id_player_id_command_id_pk" PRIMARY KEY("game_id","player_id","command_id")
);
--> statement-breakpoint
CREATE TABLE "seat_revisions" (
	"game_id" text NOT NULL,
	"player_id" text NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "seat_revisions_game_id_player_id_pk" PRIMARY KEY("game_id","player_id"),
	CONSTRAINT "seat_revisions_revision_positive" CHECK (revision > 0)
);
--> statement-breakpoint
CREATE TABLE "turn_journals" (
	"game_id" text NOT NULL,
	"turn" integer NOT NULL,
	"stage" text NOT NULL,
	"journal_json" text NOT NULL,
	CONSTRAINT "turn_journals_game_id_turn_pk" PRIMARY KEY("game_id","turn"),
	CONSTRAINT "turn_journals_turn_positive" CHECK (turn > 0),
	CONSTRAINT "turn_journals_stage" CHECK (stage IN ('collected', 'planned', 'committed', 'narrated')),
	CONSTRAINT "turn_journals_journal_json" CHECK ((journal_json::json IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "canon_events" ADD CONSTRAINT "canon_events_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_receipts" ADD CONSTRAINT "command_receipts_game_id_event_seq_canon_events_game_id_seq_fk" FOREIGN KEY ("game_id","event_seq") REFERENCES "public"."canon_events"("game_id","seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_command_receipts" ADD CONSTRAINT "hosted_command_receipts_game_id_turn_turn_journals_game_id_turn_fk" FOREIGN KEY ("game_id","turn") REFERENCES "public"."turn_journals"("game_id","turn") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat_revisions" ADD CONSTRAINT "seat_revisions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turn_journals" ADD CONSTRAINT "turn_journals_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;