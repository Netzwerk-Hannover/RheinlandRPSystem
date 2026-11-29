# Rheinland Netzwerk Bot

Modularer Discord-Bot für Rheinland Netzwerk. Einstiegspunkt ist die **index.js im Repository-Hauptverzeichnis**. Zielplattform ist Bot-Hosting mit **Node.js 24**. Alle Server-IDs, Rollen, Kanäle und Moduloptionen werden zentral über `.env` konfiguriert. Die 20 Teamränge haben jeweils eine eigene `TEAM_ROLE_*_ID`-Variable mit den aktuell gelieferten Discord-Rollen-IDs und einer festen Rangfolge im Code. Die Teamliste zeigt jede Person ausschließlich unter ihrem höchsten Teamrang und verwendet die kurzen Rollennamen ohne Rollen-ID oder weitere Zusatzrollen.

## Installation auf Bot-Hosting

1. Repository `Netzwerk-Hannover/RheinlandRPSystem` auf Branch `main` verbinden.
2. Runtime auf **Node.js 24** stellen.
3. Startbefehl: `node index.js`. Die Datei `index.js` liegt direkt im Repository-Root.
4. `npm install` ausführen.
5. Bei einem neuen Setup `.env.example` als Vorlage für `.env` verwenden. Eine vorhandene `.env` nicht überschreiben, damit deine Zugangsdaten erhalten bleiben. Bot-Token, Client-ID und die noch fehlenden Rollen-IDs in der Hosting-Umgebung eintragen. **Nie einen Bot-Token in GitHub oder in einen Chat kopieren.**
6. Das animierte GIF als `assets/logo.gif` hochladen. `BOT_AVATAR_ON_START=true` lädt es beim Start als Bot-Avatar hoch.
7. Im Discord Developer Portal mindestens Server Members Intent und Message Content Intent einschalten.

Die Bot-Rolle muss über den Rollen liegen, die der Bot verwalten soll. Der Bot braucht abhängig von aktivierten Modulen u. a. Rollen verwalten, Kanäle verwalten, Nachrichten senden/verwalten, Threads erstellen, Audit-Log einsehen, Mitglieder moderieren/kicken/bannen und Voice verbinden/sprechen.

## Ticket-System

Das Panel in `TICKET_PANEL_CHANNEL_ID` bietet fünf Ticketarten:

- **Support:** Roblox-Name, Discord-Name, Betreff und Ticket-Anliegen.
- **HighTeam:** dasselbe Formular, in der HighTeam-Kategorie.
- **Fraktion:** dasselbe Formular, in der Fraktions-Kategorie.
- **Entbannung:** Roblox-Name, Discord-Name, Roblox-ID, Ban-Grund und Entbannungs-Begründung.
- **Leitung:** Anliegen für Owner / Co-Owner; wenn `TICKET_CATEGORY_LEADERSHIP_ID` leer ist, wird die Leitungskategorie beim ersten Leitungsticket automatisch erstellt; alternativ kann ihre bestehende Kategorie-ID dort eingetragen werden.

Jede Ticketart kann eigene Teamrollen erhalten (`TICKET_*_ROLE_IDS`). Ein Teammitglied kann ein Ticket übernehmen. Beim Schließen wird ein Transcript erzeugt und der Nutzer erhält eine Sternebewertung per DM. Die Bewertung wird mit dem tatsächlichen Bearbeiter protokolliert.

## Module

Jedes Modul liegt als genau eine eigene JavaScript-Datei direkt unter `src/modules/` und wird automatisch geladen. Es gibt keine Sammeldatei und keine verschachtelten Modulordner. `npm run check` prüft zusätzlich, dass die Modulnamen eindeutig sind.

Die vorhandenen Funktionen umfassen: Bewerbungen, Autorolle, Bot-DMs/IC-Rechte, Boosts, Bugs, Leitstelle/Einsätze, Fraktionen, Hilfe, Einführung, Server-/Discord-/Team-Logs, Moderation, Zeitung, Regelwerke, Safezones, Anti-Raid/Anti-Nuke/Anti-Spam/Honeypot, Selfroles, Server-Code, Schichtsystem, Vorschläge, Support-Ping, Teamliste, Teamverwaltung, Team-Besprechung, Tickets, Verify, 24/7-Voice, Willkommen/Verlassen. Die Teamliste und Beförderungen verwenden dieselbe Rangfolge aus den einzelnen `TEAM_ROLE_*_ID`-Variablen. Die Teamverwaltung bietet `/teamjoin`, `/teamkick`, `/uprank`, `/derank` und `/teamwarn`. Alle fünf Befehle sind ausschließlich mit `TEAM_MANAGEMENT_COMMAND_ROLE_ID` nutzbar. Änderungen werden im `TEAM_LOG_CHANNEL_ID` protokolliert und erwähnen `TEAM_UPDATE_PING_ROLE_ID`. Teamwarnungen laufen nach 30 Tagen automatisch ab.

## Team-Rangordnung und Rechte

Die Teamrollen werden in `.env.example` einzeln eingetragen. Die Reihenfolge ist fest: Projektinhaber, Stv. Projektinhaber, Projektleitung, Stv. Projektleitung, Management, Stv. Management, Teamleitung, Stv. Teamleitung, Fraktionverwaltung, Eventmanager, Stv. Eventmanager, Head Admin, Admin, Test Admin, Head Moderator, Moderator, Test Moderator, Head Supporter, Supporter und Test Supporter.

Die ersten acht Ränge gehören zur Management-Gruppe. Head Admin und Admin gehören zur Admin-Gruppe. Test Admin und Test Moderator dürfen zunächst nur Verwarnungen und Timeouts ausführen; vollständige Moderationsbefehle bleiben den regulären Moderator-Rängen vorbehalten; die drei Support-Ränge werden für Support-Tickets und Support-Pings verwendet. Fraktionverwaltung kann die Fraktionsverwaltung nutzen; Eventmanager können Zeitungs-/News-Beiträge veröffentlichen und Einsätze verwalten. Zusätzliche Rollen können über die Gruppenvariablen in `.env` ergänzt werden.

Wenn mindestens eine neue `TEAM_ROLE_*_ID`-Variable gesetzt ist, bilden diese Variablen die Rangfolge. `TEAM_HIERARCHY_ROLE_IDS` und `TEAM_ROLE_IDS` bleiben nur für ältere Konfigurationen beziehungsweise zusätzliche Rollen erhalten.

## Kanäle aus deiner aktuellen Zuordnung

Die 20 Teamrollen und die sieben Zusatzrollen aus der aktuellen Rollenliste sind in `.env.example` eingetragen. Nicht gelieferte Kanal-IDs und optionale Rollenfelder bleiben leer; der Bot-Token ist aus Sicherheitsgründen immer leer.

## Speicherung

Die Datenbank liegt in `DATA_DIR/rheinland-data.json`. Auf Bot-Hosting muss `DATA_DIR` auf einen dauerhaft gespeicherten Pfad zeigen, damit Bewerbungen, Tickets, Schichten, Fraktionen, Feedback und weitere Daten Deployments und Neustarts überstehen.

## Slash-Commands

Slash-Commands werden vor dem Gateway-Login aus allen geladenen Modulen erstellt und ausschließlich als Guild-Commands für `GUILD_ID` registriert. Die Registrierung ersetzt die bisherige Server-Liste vollständig, entfernt alte globale Commands und liest die Liste anschließend zur Kontrolle von Discord zurück. Bei einem API-Fehler oder einer unvollständigen Liste bricht der Start ab, statt einen scheinbar aktiven Bot ohne aktuelle Commands zu starten. `COMMAND_CHANNEL_ID` beschränkt die Ausführung optional auf einen bestimmten Textkanal. Es gibt absichtlich keine Settings-Slash-Commands; Einstellungen erfolgen zentral über `.env`.

## Prüfung

`npm run check` prüft die JavaScript-Syntax und die grundlegende Exportstruktur aller Module. Ein echter Gateway-, Rollen- und Berechtigungstest benötigt die Pakete und einen gültigen Token in der Hosting-Umgebung.

Zusatzrollen: `RESIDENT_ROLE_ID` wird bei neuen Mitgliedern automatisch vergeben, `HIGH_TEAM_ROLE_ID` erhält Zugriff auf HighTeam-Tickets, `ON_DUTY_ROLE_ID` wird beim Ein- und Ausstempeln automatisch gesetzt beziehungsweise entfernt. Das Nametag-Modul setzt für Bürger und Teammitglieder passende Nickname-Präfixe. Manuelle Nickname-Änderungen werden erkannt und anschließend geschützt. Bereits vorhandene Mitglieder werden beim Start einmalig abgeglichen. Die Bot-Application-Emojis werden zentral aus der Discord-Anwendung geladen.
