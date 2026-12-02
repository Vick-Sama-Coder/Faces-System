const CANAL = "faces-data-changed";
const CHAVE_STORAGE = "faces:data-changed";

function temWindow() {
    return typeof window !== "undefined";
}

let canal = null;

if (typeof BroadcastChannel !== "undefined") {
    try {
        canal = new BroadcastChannel(CANAL);
    } catch {
        canal = null;
    }
}

// Avisa a propria aba e as outras abas de que uma escrita alterou dados que
// aparecem em listagens e relatorios. Nao substitui o refetch: so o pede.
export function notificarDadosAlterados(detalhe = {}) {
    if (!temWindow()) return;

    const evento = { ...detalhe, em: Date.now() };
    window.dispatchEvent(new CustomEvent("faces:data-changed", { detail: evento }));

    if (canal) {
        canal.postMessage(evento);
        return;
    }

    // Fallback para browsers sem BroadcastChannel: o evento storage chega as
    // outras abas; a aba atual ja recebeu o CustomEvent acima.
    try {
        window.localStorage.setItem(CHAVE_STORAGE, JSON.stringify(evento));
    } catch {
        // sem armazenamento local; o evento local ja foi emitido
    }
}

export function ouvirDadosAlterados(callback) {
    if (!temWindow()) return () => {};

    const aoReceberLocal = (evento) => callback(evento.detail || {});
    const aoReceberCanal = (evento) => callback(evento.data || {});
    const aoReceberStorage = (evento) => {
        if (evento.key !== CHAVE_STORAGE || !evento.newValue) return;

        try {
            callback(JSON.parse(evento.newValue));
        } catch {
            // payload invalido: ignora
        }
    };

    window.addEventListener("faces:data-changed", aoReceberLocal);

    if (canal) {
        canal.addEventListener("message", aoReceberCanal);
    } else {
        window.addEventListener("storage", aoReceberStorage);
    }

    return () => {
        window.removeEventListener("faces:data-changed", aoReceberLocal);

        if (canal) {
            canal.removeEventListener("message", aoReceberCanal);
        } else {
            window.removeEventListener("storage", aoReceberStorage);
        }
    };
}
