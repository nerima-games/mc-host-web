"""usage: break.py <mutation>. Breaks the product in this checkout, one way at a time; run on a throwaway runner only."""
import os, sys
SERVER = 'node_modules/@nerima-games/mc-server/dist/apps/multiplayer-server/core.js'
TRAVEL = 'node_modules/@nerima-games/mx-gameplay/dist/domain/end-portal-travel.js'
HOST = 'apps/web/player-ui-runtime.ts'
ARRIVAL = "        sendMessage(client, {\n            _tag: 'RealmTransferSnapshot',"
ANSWER = "        sendMessage(client, result);\n        if (message._tag === 'EndPortalUseCommand') {"
TAIL = "        if (message._tag === 'EndPortalUseCommand') {"
MUTATIONS = {
    'arrival-none': (SERVER, ARRIVAL, ARRIVAL.replace('sendMessage', 'if (false) sendMessage')),
    'arrival-twice': (SERVER, ARRIVAL, ARRIVAL.replace('sendMessage', 'for (let copy = 0; copy < 2; copy += 1) sendMessage')),
    'arrival-other-id': (SERVER, ARRIVAL + "\n            commandId: arrival.commandId,", ARRIVAL.replace('sendMessage', "for (const commandId of [arrival.commandId, 'someone-else']) sendMessage") + "\n            commandId,"),
    'arrival-elsewhere': (SERVER, 'destinationWorld: worldId,\n            at: { ...arrival.at }', "destinationWorld: 'overworld',\n            at: { ...arrival.at }"),
    'answer-none': (SERVER, ANSWER, "        if (!message._tag.endsWith('PortalUseCommand')) sendMessage(client, result);\n" + TAIL),
    'answer-twice': (SERVER, ANSWER, "        sendMessage(client, result);\n        sendMessage(client, result);\n" + TAIL),
    'unknown-message': (SERVER, ANSWER, "        sendMessage(client, result);\n        client.send(JSON.stringify({ _tag: 'SomethingNew', commandId: message.commandId }));\n" + TAIL),
    'no-travel': (TRAVEL, "(block) => block === END_PORTAL_BLOCK.PORTAL", "() => false"),
    'position-only': (HOST, "        yawRadians: Math.PI,\n      },\n      'end',", "        yawRadians: Math.PI,\n      },\n      'overworld',"),
}
path, old, new = MUTATIONS[sys.argv[1]]
real = os.path.realpath(path)
text = open(real).read()
if text.count(old) != 1: sys.exit(f'{sys.argv[1]}: the code to break occurs {text.count(old)} times in {path}')
broken = text.replace(old, new)
os.replace(real, real + '.whole')
open(real, 'w').write(broken)
