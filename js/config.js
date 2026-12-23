// What the site knows without asking the server.
//
// PLUS says whether the account side (login, Keysmash Plus) is offered:
//   "off"      never shown, and the API is never called
//   "preview"  shown only to those who opened the site with ?preview=1 (it is remembered; ?preview=0 turns it off)
//   "on"       shown to everyone
// The server has its own switch (PLUS in worker/wrangler.toml); this one only decides what is shown.
// A visitor who is not logged in never causes a call to the API: the game needs none. The exceptions are the top
// lists: opening them reads a list (and asks where the visitor's best score would stand). Storing needs a login.
export const PLUS = "on";
