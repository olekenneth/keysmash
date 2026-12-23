// What the site knows without asking the server.
//
// PLUS says whether the account side (login, Keysmash Plus) is offered:
//   "off"      never shown, and the API is never called
//   "preview"  shown only to those who opened the site with ?preview=1 (it is remembered; ?preview=0 turns it off)
//   "on"       shown to everyone
// The server has its own switch (PLUS in worker/wrangler.toml); this one only decides what is shown.
// A visitor who is not logged in causes no call to the API while playing: the game needs none. The top lists are the
// exception: a list is read when it is opened, and once (then remembered for ten minutes) when a run that has a list
// ends. No score is sent by that; storing one needs a login.
export const PLUS = "on";

// Is the top list shown on the results screen? It costs one request per list and visitor every ten minutes; set it
// to false and the lists are only read when somebody opens them.
export const TOP_AFTER_RUN = true;
