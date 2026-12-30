/** The diagram whose card the user saw cut at the edge (S14). */
const node = (id: string, label: string, group: string | undefined, description: string, extra: object = {}) => ({ id, label, ...(group ? { group } : {}), description, ...extra });
const edge = (from: string, to: string, label: string, style?: string) => ({ from, to, label, ...(style ? { style } : {}) });

export const MACHINES = {
  direction: "LR",
  groups: [{ id: "here", label: "Tu máquina" }, { id: "there", label: "Las otras máquinas" }],
  nodes: [
    node("you", "Tú en cc", undefined, "Miras y respondes desde tu terminal", { kind: "client" }),
    node("screen", "Pantalla de cc", "here", "Muestra las sesiones de todas partes"),
    node("reader", "Lector de sesiones", "here", "Lee lo que publica cada sesión"),
    node("actions", "Envío de acciones", "here", "Manda tus respuestas y mensajes"),
    node("local", "Sesiones de aquí", "here", "Los chats que corren en esta", { kind: "external" }),
    node("link", "Conexión", "here", "Une esta máquina con las demás", { status: "planned" }),
    node("helper", "Ayudante", "there", "Corre en cada una de ellas", { status: "planned" }),
    node("remote", "Sesiones de allá", "there", "Los chats de las otras máquinas", { kind: "external" }),
  ],
  edges: [
    edge("you", "screen", "Teclado y ratón"),
    edge("reader", "screen", "Estado y mensajes", "data"),
    edge("local", "reader", "Publica su estado", "data"),
    edge("screen", "actions", "Lo que envías"),
    edge("actions", "local", "Entrega y confirma"),
    edge("link", "screen", "Sesiones de allá", "data"),
    edge("actions", "link", "Acción para otra máquina", "async"),
    edge("link", "helper", "SSH abierto", "async"),
    edge("remote", "helper", "Publica su estado", "data"),
    edge("helper", "remote", "Entrega y confirma"),
  ],
};
