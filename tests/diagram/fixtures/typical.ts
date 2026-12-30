/** Two ordinary architectures a card must draw as boxes and arrows (S14). */
const node = (id: string, label: string, extra: object = {}) => ({ id, label, ...extra });
const edge = (from: string, to: string, label: string) => ({ from, to, label });

export const CHECKOUT = {
  groups: [{ id: "back", label: "Backend" }],
  nodes: [
    node("web", "Web app", { kind: "client", description: "Customers browse and pay" }),
    node("api", "Checkout API", { group: "back", description: "Validates carts and takes payments" }),
    node("orders", "Orders DB", { group: "back", kind: "database", description: "Orders and their line items" }),
    node("mail", "Receipt mailer", { group: "back", description: "Sends the receipt" }),
    node("pay", "Payment provider", { kind: "external", description: "Charges the card" }),
  ],
  edges: [
    edge("web", "api", "Places orders"),
    edge("api", "orders", "Writes orders"),
    edge("api", "pay", "Charges the card"),
    edge("api", "mail", "Asks for a receipt"),
    edge("pay", "api", "Confirms payment"),
  ],
};

export const PIPELINE = {
  groups: [{ id: "in", label: "Ingest" }, { id: "work", label: "Processing" }, { id: "out", label: "Serving" }],
  nodes: [
    node("app", "Mobile app", { group: "in" }),
    node("gate", "Ingest gateway", { group: "in" }),
    node("queue", "Event queue", { group: "in", kind: "queue" }),
    node("parse", "Parser", { group: "work" }),
    node("enrich", "Enricher", { group: "work" }),
    node("rules", "Rules engine", { group: "work" }),
    node("store", "Warehouse", { group: "out", kind: "database" }),
    node("api", "Query API", { group: "out" }),
    node("dash", "Dashboard", { group: "out" }),
    node("alerts", "Alert sender", { group: "out" }),
  ],
  edges: [
    edge("app", "gate", "Raw events"),
    edge("gate", "queue", "Accepted events"),
    edge("queue", "parse", "Batches"),
    edge("parse", "enrich", "Typed records"),
    edge("enrich", "rules", "Full records"),
    edge("enrich", "store", "Rows"),
    edge("rules", "alerts", "Matches"),
    edge("store", "api", "Query results"),
    edge("api", "dash", "Charts"),
  ],
};
