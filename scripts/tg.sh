# Telegram: define tg "mensaje". El número de chat sale del secreto TELEGRAM_CHAT_ID; si no está, de datos/tg.enc (cifrado con TA_LLAVE);
# (el bot no conversa: solo envía avisos; el «hola» de Francisco sirve para detectar su chat)
# (renovar sesión: datos/estado.json debe quedar CERRADA para que el turno tome TA_SESSION)
# si tampoco, se toma del último mensaje que Francisco le escribió al bot (getUpdates) y se guarda cifrado para las próximas veces.
TG_CHAT="${TG_CHAT:-}"
if [ -z "$TG_CHAT" ] && [ -f datos/tg.enc ] && [ -n "$TA_LLAVE" ]; then TG_CHAT=$(openssl enc -d -aes-256-cbc -pbkdf2 -in datos/tg.enc -pass env:TA_LLAVE 2>/dev/null); fi
if [ -z "$TG_CHAT" ] && [ -n "$TG_TOKEN" ]; then
  TG_CHAT=$(curl -s "https://api.telegram.org/bot$TG_TOKEN/getUpdates" | jq -r '[.result[]? | (.message // .my_chat_member // empty) | .chat.id] | last // empty' 2>/dev/null)
  if [ -n "$TG_CHAT" ] && [ -n "$TA_LLAVE" ]; then mkdir -p datos; printf '%s' "$TG_CHAT" | openssl enc -aes-256-cbc -pbkdf2 -salt -out datos/tg.enc -pass env:TA_LLAVE; echo "telegram: chat encontrado y guardado cifrado"; fi
fi
tg() { if [ -n "$TG_TOKEN" ] && [ -n "$TG_CHAT" ]; then curl -s -o /dev/null -w "telegram %{http_code}\n" "https://api.telegram.org/bot$TG_TOKEN/sendMessage" --data-urlencode "chat_id=$TG_CHAT" --data-urlencode "text=$1"; else echo "telegram sin configurar (falta TELEGRAM_TOKEN o escribirle al bot)"; fi; }
