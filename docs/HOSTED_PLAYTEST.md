# Hosted playtests

Build the server and Mesa with `pnpm build` and `pnpm --filter @astarion/table build`, then set `ASTARION_MESA_DIR` to the absolute path to `apps/table/dist`. Supply the provider key and `ASTARION_GAME_PASSWORD` in the environment. Keep game data, logs and checkpoints in a private directory outside the checkout.

To retain rejected narration for calibration, set `ASTARION_PRIVATE_TERRA_TRACE` to an absolute JSONL path in that private directory. The host writes rejected drafts there, not to canon or the public audit. Drafts may contain information withheld from players; do not share them with the table.

```sh
pnpm dm host --runtime 2 --seats 4 --dados auto --cap-usd 100 \
  --log "$RUN/audit.jsonl" --data-dir "$RUN/games" \
  --checkpoints-dir "$RUN/checkpoints"
```

`--seats 2|3|4` prints one private invitation per seat. Without `--seats`, the host starts a two-seat lobby with the original shared invitation. Give each player only their own link and the table password separately. A dedicated link creates its character on first use and reopens the same character on subsequent use, including after a restart. Treat the link and password together as access to that seat for the life of the game. A loopback bind stays private; use a private proxy when hosting across machines.

The spend cap uses estimated standard-rate OpenAI token prices and reserves for each request before sending it, including concurrent requests. It accounts for both the director and narrator and keeps reservations for calls with unknown usage. Only official OpenAI models with known prices are supported with the cap. `.model-spend.sqlite` in `--data-dir` stores the cap and spend, so a process restart or restoring an earlier game does not reset the tally. Keep this file in place; an existing ledger does not accept a different cap. Review the table notice and audit if the cap is reached.

## Resume from a checkpoint

`--checkpoints-dir` writes `<game-id>/round-0.sqlite` when the last seat opens the table, before any Turn 1 actions, and `round-<n>.sqlite` after each finalized round. Check the private audit for `round_checkpoint` or `checkpoint_error`. A checkpoint contains the campaign, transcript, and seat credentials; never commit or publish it.

1. Ask players to hold and stop the host gracefully. Keep copies of the current game database and audit before replacing anything.
2. In the **same** `--data-dir`, replace only `game_<id>.sqlite` with the selected backup under that exact original name. Ensure the stopped database has no stale `-wal` or `-shm` sidecars at that name before starting the host. Do not rewind `.model-spend.sqlite` or `.seat-revocations.sqlite`. The seat ledger keeps rotations made through recovery: an old bearer token and a used recovery link stay invalid after restore. This does not revoke the permanent seat invitation.
3. Restart with the same game password, data directory, and model settings. Replace `--seats 4` with `--resume-game game_<id>` to print the existing links without opening a new lobby. Use a new audit path and checkpoint directory to keep the old branch intact.
4. Have players reload their links. An expired combat deadline in a restored, completed round gets a fresh turn window. Confirm the restored turn before letting players act again.
