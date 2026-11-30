# Methodology

## Blind A/B Evaluation

- Each battle pairs two distinct active models rendered under the same `prompt_version` and output specification.
- Left/right placement (`A` vs `B`) is randomized per battle on the server.
- Video URLs use random/content-hashed filenames so model identity cannot be inferred from network requests.

## Vote Outcomes & Elo

- **Initial Rating:** 1000
- **K-Factor:** 32
- **Outcomes:**
  - `A_WIN`: $S_A = 1, S_B = 0$
  - `B_WIN`: $S_A = 0, S_B = 1$
  - `TIE`: $S_A = 0.5, S_B = 0.5$
  - `BOTH_BAD`: Recorded separately in `both_bad_count`; **does not** update Elo ratings.
  - `SKIP`: Recorded in `skip_events`; does not affect Elo.

## Limitations

- Small sample sizes produce high variance in Elo; models with fewer than 10 scored matches are flagged as `Low sample`.
- Anonymous browser `localStorage` tokens (hashed with SHA-256 on the server) provide lightweight duplicate protection, not strong identity verification.
