/// The names this app reads in answers: `supplier` (once `factory`, renamed in Nov 2026). Sent as `x-names` with
/// every call, so the server answers with the new names only. A save queued by an app from before (no names of its
/// own) goes without it, as that app sent it: its fields are read the old way and its answer carries the old names
/// beside the new. A save keeps the names it was written in, and is always sent with those.
const kNames = 'supplier.2';
