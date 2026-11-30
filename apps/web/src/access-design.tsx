import { useEffect, useRef, useState } from "react";

type Matrix = {
  addData(value: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, column: number): boolean;
};
type QrWindow = Window & { qrcode?: (version: number, level: "M") => Matrix };

export function Brand() {
  return (
    <span className="km-brand">
      <span className="km-mark" aria-hidden="true">
        <i />
        <b />
        <em />
      </span>
      <span>
        <strong>Knowledge</strong> Manager
      </span>
    </span>
  );
}

export function TotpSetup({ uri }: { uri: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState("");
  const secret = new URL(uri).searchParams.get("secret") ?? "";

  useEffect(() => {
    const target = canvas.current;
    const createQr = (window as QrWindow).qrcode;
    if (!target || !createQr) return;
    try {
      const qr = createQr(0, "M");
      qr.addData(uri);
      qr.make();
      const size = qr.getModuleCount();
      const scale = 5;
      target.width = (size + 8) * scale;
      target.height = target.width;
      const context = target.getContext("2d");
      if (!context) return;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, target.width, target.height);
      context.fillStyle = "#18181b";
      for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
          if (qr.isDark(row, column)) {
            context.fillRect(
              (column + 4) * scale,
              (row + 4) * scale,
              scale,
              scale,
            );
          }
        }
      }
      setAvailable(true);
      return () => context.clearRect(0, 0, target.width, target.height);
    } catch {
      setAvailable(false);
    }
  }, [uri]);

  return (
    <div className="km-totp">
      <p>Abra seu aplicativo autenticador e adicione uma conta.</p>
      <canvas
        ref={canvas}
        hidden={!available}
        data-sensitive
        role="img"
        aria-label="QR Code para configurar o autenticador"
      />
      <details open={!available}>
        <summary>Configurar com uma chave manual</summary>
        <label>
          Chave de configuração
          <input data-sensitive readOnly value={secret} />
        </label>
        <button
          className="km-secondary"
          type="button"
          onClick={() => {
            if (!navigator.clipboard) {
              setStatus("Selecione e copie a chave manualmente.");
              return;
            }
            void navigator.clipboard
              .writeText(secret)
              .then(() => setStatus("Chave copiada."))
              .catch(() => setStatus("Selecione e copie a chave manualmente."));
          }}
        >
          Copiar chave
        </button>
        {status && <p role="status">{status}</p>}
      </details>
    </div>
  );
}
