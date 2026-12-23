/**
 * The public half of the key that signs release manifests.
 *
 * The private half is NEVER in this repository; it lives in the `PI_CENTRAL_RELEASE_KEY` GitHub
 * Actions secret and in the maintainer's own offline storage. `install.sh` embeds the same PEM so a
 * fresh machine can verify a manifest before Node exists. A test compares the two, because a key
 * rotation that updated one and not the other would make every install and every update refuse.
 */
export const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEegsaJKMuVjwVLhjz4lzWEx1CVSTR
zpuzE/jb4/EwJou3OcVjM0y45xEF9KgbJWYFOuTcwysWGdVSDlAc8IaEEg==
-----END PUBLIC KEY-----
`;
