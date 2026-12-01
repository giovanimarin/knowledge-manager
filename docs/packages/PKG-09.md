# PKG-09 — Motor multicanal e notificações

Base PKG-07, PKG-08 e PKG-UX. Escopo normativo em C4, C6, U7 e UC-01/03–09. Os adaptadores oficiais de WhatsApp, Teams e Slack são entregues nos pacotes próprios.

| Marco | Capacidades e critérios verificáveis |
|---|---|
| N1 Motor | Instalação, segredo e rotação (UC-03). Inbox antes de ACK, dedup, processamento e outbox duráveis com recuperação após reinício (UC-01). Estado monotônico, DLQ, retry e observabilidade sem payload em logs (UC-08). |
| N2 Identidade e distribuição | Prova de titularidade por canal, vínculo único temporário, expiração, revogação, step-up e isolamento (UC-05). Continuidade confirmada, histórico C4 e destinatários coletivos verificados (UC-04). Reautorização e política de distribuição antes de cada envio ou replay (UC-09). |
| N3 Multimodal e avisos | Processar temporariamente documentos, imagens, OCR, voz e visão, com segurança, confirmação e metering (UC-06). Eventos de domínio, preferências, central web, avisos críticos, resumos, horários, aprovação e controle de entrega (UC-07). |

G4 e validação dos protocolos de provedores em ambiente real permanecem no backlog final. A integração com C4 deve compartilhar o turno persistido e respeitar permissões e citações da origem.
