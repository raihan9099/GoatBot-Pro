const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");

const baseApiUrl = async () => {
    return "https://raihanbby-cat.onrender.com";
};

const autoChatThreads = new Set();
const annoyingThreads = new Set();
const replyQueues = new Map();

const userAutoUsed  = new Map();
const USER_AUTO_TTL = 6 * 60 * 60 * 1000;

const senderCooldown  = new Map();
const SENDER_COOLDOWN = 8000;
const SKIP_PROBABILITY = 0.0;
const MAX_MSG_AGE_MS  = 15000;

const REPLY_DELAY     = 10000;
const MAX_QUEUE       = 50;
const MAX_PER_MINUTE  = 20;
const rateBuckets     = new Map();

const STATE_FILE = path.join(__dirname, "cache", "bby_global_state.json");

function loadGlobalState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            const data = fs.readJsonSync(STATE_FILE);
            return !!data.globalAnnoying;
        }
    } catch (e) {
        console.error("[bby.state] load error:", e.message);
    }
    return false;
}

function saveGlobalState(value) {
    try {
        fs.ensureDirSync(path.dirname(STATE_FILE));
        fs.writeJsonSync(STATE_FILE, { globalAnnoying: !!value });
    } catch (e) {
        console.error("[bby.state] save error:", e.message);
    }
}

let GLOBAL_ANNOYING = loadGlobalState();

function hasUserUsedAuto(threadID, senderID) {
    const key = `${threadID}:${senderID}`;
    const t = userAutoUsed.get(key);
    if (!t) return false;
    if (Date.now() - t > USER_AUTO_TTL) {
        userAutoUsed.delete(key);
        return false;
    }
    return true;
}

function markUserAutoUsed(threadID, senderID) {
    userAutoUsed.set(`${threadID}:${senderID}`, Date.now());
}

function resetUserAuto(threadID, senderID) {
    userAutoUsed.delete(`${threadID}:${senderID}`);
}

function isStale(event) {
    const ts = event.timestamp || event.timestampMs;
    if (!ts) return false;
    const age = Date.now() - Number(ts);
    const ageMs = age < 1e11 ? age : age / 1000;
    return ageMs > MAX_MSG_AGE_MS;
}

function isSenderCoolingDown(threadID, senderID) {
    const key = `${threadID}:${senderID}`;
    const last = senderCooldown.get(key) || 0;
    if (Date.now() - last < SENDER_COOLDOWN) return true;
    senderCooldown.set(key, Date.now());
    return false;
}

function shouldSkipRandomly() {
    return Math.random() < SKIP_PROBABILITY;
}

function getBotID(api) {
    try { return String(api.getCurrentUserID()); } catch (_) { return null; }
}

function isBotMessage(api, event) {
    const botID = getBotID(api);
    if (botID && String(event.senderID) === botID) return true;
    if (event.messageReply && event.messageReply.senderID) {
        if (botID && String(event.messageReply.senderID) === botID &&
            String(event.senderID) === botID) return true;
    }
    return false;
}

const FANCY_MAP = (() => {
    const map = {};

    const boldUpper = "𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇𝐈𝐉𝐊𝐋𝐌𝐍𝐎𝐏𝐐𝐑𝐒𝐓𝐔𝐕𝐖𝐗𝐘𝐙";
    const boldLower = "𝐚𝐛𝐜𝐝𝐞𝐟𝐠𝐡𝐢𝐣𝐤𝐥𝐦𝐧𝐨𝐩𝐪𝐫𝐬𝐭𝐮𝐯𝐰𝐱𝐲𝐳";
    for (let i = 0; i < 26; i++) {
        map[boldUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[boldLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }
    const boldDigits = "𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗";
    for (let i = 0; i < 10; i++) map[boldDigits.codePointAt(i * 2)] = String(i);

    const italicUpper = "𝐴𝐵𝐶𝐷𝐸𝐹𝐺𝐻𝐼𝐽𝐾𝐿𝑀𝑁𝑂𝑃𝑄𝑅𝑆𝑇𝑈𝑉𝑊𝑋𝑌𝑍";
    const italicLower = "𝑎𝑏𝑐𝑑𝑒𝑓𝑔ℎ𝑖𝑗𝑘𝑙𝑚𝑛𝑜𝑝𝑞𝑟𝑠𝑡𝑢𝑣𝑤𝑥𝑦𝑧";
    for (let i = 0; i < 26; i++) {
        map[italicUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[italicLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const biUpper = "𝑨𝑩𝑪𝑫𝑬𝑭𝑮𝑯𝑰𝑱𝑲𝑳𝑴𝑵𝑶𝑷𝑸𝑹𝑺𝑻𝑼𝑽𝑾𝑿𝒀𝒁";
    const biLower = "𝒂𝒃𝒄𝒅𝒆𝒇𝒈𝒉𝒊𝒋𝒌𝒍𝒎𝒏𝒐𝒑𝒒𝒓𝒔𝒕𝒖𝒗𝒘𝒙𝒚𝒛";
    for (let i = 0; i < 26; i++) {
        map[biUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[biLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const scUpper = "𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵";
    const scLower = "𝒶𝒷𝒸𝒹ℯ𝒻ℊ𝒽𝒾𝒿𝓀𝓁𝓂𝓃ℴ𝓅𝓆𝓇𝓈𝓉𝓊𝓋𝓌𝓍𝓎𝓏";
    for (let i = 0; i < 26; i++) {
        map[scUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[scLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const monoUpper = "𝙰𝙱𝙲𝙳𝙴𝙵𝙶𝙷𝙸𝙹𝙺𝙻𝙼𝙽𝙾𝙿𝚀𝚁𝚂𝚃𝚄𝚅𝚆𝚇𝚈𝚉";
    const monoLower = "𝚊𝚋𝚌𝚍𝚎𝚏𝚐𝚑𝚒𝚓𝚔𝚕𝚖𝚗𝚘𝚙𝚚𝚛𝚜𝚝𝚞𝚟𝚠𝚡𝚢𝚣";
    for (let i = 0; i < 26; i++) {
        map[monoUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[monoLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const dsUpper = "𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ";
    const dsLower = "𝕒𝕓𝕔𝕕𝕖𝕗𝕘𝕙𝕚𝕛𝕜𝕝𝕞𝕟𝕠𝕡𝕢𝕣𝕤𝕥𝕦𝕧𝕨𝕩𝕪𝕫";
    for (let i = 0; i < 26; i++) {
        map[dsUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[dsLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }
    const dsDigits = "𝟘𝟙𝟚𝟛𝟜𝟝𝟞𝟟𝟠𝟡";
    for (let i = 0; i < 10; i++) map[dsDigits.codePointAt(i * 2)] = String(i);

    const bssUpper = "𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭";
    const bssLower = "𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇";
    for (let i = 0; i < 26; i++) {
        map[bssUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[bssLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }
    const bssDigits = "𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵";
    for (let i = 0; i < 10; i++) map[bssDigits.codePointAt(i * 2)] = String(i);

    const issUpper = "𝘈𝘉𝘊𝘋𝘌𝘍𝘎𝘏𝘐𝘑𝘒𝘓𝘔𝘕𝘖𝘗𝘘𝘙𝘚𝘛𝘜𝘝𝘞𝘟𝘠𝘡";
    const issLower = "𝘢𝘣𝘤𝘥𝘦𝘧𝘨𝘩𝘪𝘫𝘬𝘭𝘮𝘯𝘰𝘱𝘲𝘳𝘴𝘵𝘶𝘷𝘸𝘹𝘺𝘻";
    for (let i = 0; i < 26; i++) {
        map[issUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[issLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const bissUpper = "𝘼𝘽𝘾𝘿𝙀𝙁𝙂𝙃𝙄𝙅𝙆𝙇𝙈𝙉𝙊𝙋𝙌𝙍𝙎𝙏𝙐𝙑𝙒𝙓𝙔𝙕";
    const bissLower = "𝙖𝙗𝙘𝙙𝙚𝙛𝙜𝙝𝙞𝙟𝙠𝙡𝙢𝙣𝙤𝙥𝙦𝙧𝙨𝙩𝙪𝙫𝙬𝙭𝙮𝙯";
    for (let i = 0; i < 26; i++) {
        map[bissUpper.codePointAt(i * 2)] = String.fromCharCode(65 + i);
        map[bissLower.codePointAt(i * 2)] = String.fromCharCode(97 + i);
    }

    const smallCaps = {
        "ᴀ":"a","ʙ":"b","ᴄ":"c","ᴅ":"d","ᴇ":"e","ꜰ":"f","ɢ":"g","ʜ":"h","ɪ":"i","ᴊ":"j",
        "ᴋ":"k","ʟ":"l","ᴍ":"m","ɴ":"n","ᴏ":"o","ᴘ":"p","ǫ":"q","ʀ":"r","ꜱ":"s","ᴛ":"t",
        "ᴜ":"u","ᴠ":"v","ᴡ":"w","x":"x","ʏ":"y","ᴢ":"z"
    };
    Object.assign(map, smallCaps);

    return map;
})();

function toFancy(text) {
    if (typeof text !== "string") return text;
    let out = "";
    for (const ch of text) {
        const cp = ch.codePointAt(0);
        out += (FANCY_MAP[cp] != null) ? FANCY_MAP[cp] : ch;
    }
    return out;
}

function isSelf(api, userID) {
    try {
        const selfID = api.getCurrentUserID();
        return selfID && String(selfID) === String(userID);
    } catch (_) { return false; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function enqueueReply(api, event, userText, authorID, chainDepth = 1) {
    const threadID = event.threadID;

    const now = Date.now();
    let bucket = rateBuckets.get(threadID) || [];
    bucket = bucket.filter(t => now - t < 60000);
    if (bucket.length >= MAX_PER_MINUTE) return;
    bucket.push(now);
    rateBuckets.set(threadID, bucket);

    let q = replyQueues.get(threadID);
    if (!q) { q = { queue: [], running: false }; replyQueues.set(threadID, q); }
    if (q.queue.length >= MAX_QUEUE) return;

    q.queue.push({ event, userText, senderID: authorID, chainDepth });
    if (!q.running) runQueue(api, threadID);
}

async function runQueue(api, threadID) {
    const q = replyQueues.get(threadID);
    if (!q) return;
    q.running = true;

    while (q.queue.length) {
        const item = q.queue.shift();
        const { event, userText, senderID, chainDepth } = item;

        if (isSelf(api, senderID)) continue;

        try {
            const link = `${await baseApiUrl()}/baby`;
            const raw = (await axios.get(
                `${link}?text=${encodeURIComponent(String(userText).toLowerCase())}&senderID=${senderID}&font=1`
            )).data.reply;

            const a = toFancy(raw);

            await new Promise(resolve => {
                api.sendMessage(a, event.threadID, (error, info) => {
                    if (!error && info && info.messageID) {
                        global.GoatBot.onReply.set(info.messageID, {
                            commandName: "bby",
                            type: "reply",
                            messageID: info.messageID,
                            author: senderID,
                            chainDepth,
                            a
                        });
                    }
                    resolve();
                }, event.messageID);
            });
        } catch (err) {
            console.error("[bby.queue]", err.message || err);
        }

        if (q.queue.length) await sleep(REPLY_DELAY);
    }

    q.running = false;
    if (!q.queue.length) replyQueues.delete(threadID);
}

const ADMIN_KEYWORDS = [
    "admin", "owner", "malik", "boss", "creator", "master",
    "banaise", "banaiche", "baniyeche", "toiri",
    "who made", "who created", "who is your",
    "ke banaise", "ke banaiche", "ke toiri", "ke baniyeche",
    "tor owner", "tor admin", "tor malik",
    "amar admin", "amar owner",
    "your admin", "your owner", "your creator", "your boss", "your master"
];

function isAdminAsk(text) {
    const t = String(text || "").toLowerCase();
    return ADMIN_KEYWORDS.some(k => t.includes(k));
}

module.exports.config = {
    name: "bby",
    aliases: ["baby", "bbe", "babe", "sam", "hina", "raihan", "okhey"],
    version: "8.8.0",
    author: "raihan",
    countDown: 0,
    role: 0,
    description: "better then all sim simi (global annoying + rate-limit safe)",
    category: "chat",
    guide: {
        en: "{pn} on/off OR {pn} annoying on/off (GLOBAL) OR\n{pn} [anyMessage] OR\nteach [YourMessage] - [Reply1], [Reply2]... OR\nteach react [YourMessage] - [react1], [react2]... OR\nremove [YourMessage] OR\nrm [YourMessage] - [indexNumber] OR\nmsg [YourMessage] OR\nlist OR\nlist all [limit] OR\nedit [YourMessage] - [NewMessage]"
    }
};

module.exports.onStart = async ({ api, event, args, usersData }) => {
    const link = `${await baseApiUrl()}/baby`;
    const raihan = args.join(" ").toLowerCase();
    const uid = event.senderID;
    let command, comd, final;

    try {
        if (raihan === "annoying on" || raihan === "annoy on") {
            GLOBAL_ANNOYING = true;
            saveGlobalState(true);
            userAutoUsed.clear();
            return api.sendMessage(
                "😈 GLOBAL Annoying mode ON.\nপ্রতি user প্রথম মেসেজে একবার auto reply পাবে, তারপর শুধু reply-chain এ reply পাবে।",
                event.threadID, event.messageID
            );
        }
        if (raihan === "annoying off" || raihan === "annoy off") {
            GLOBAL_ANNOYING = false;
            saveGlobalState(false);
            userAutoUsed.clear();
            return api.sendMessage("😌 GLOBAL Annoying mode OFF. সব user reset.", event.threadID, event.messageID);
        }

        if (raihan === "annoying reset" || raihan === "annoy reset") {
            userAutoUsed.clear();
            return api.sendMessage("♻️ সব user এর auto-used reset হয়েছে।", event.threadID, event.messageID);
        }

        if (raihan === "on") {
            autoChatThreads.add(event.threadID);
            annoyingThreads.delete(event.threadID);
            return api.sendMessage(
                "✅ Bby auto-chat ON (reply to my message only).",
                event.threadID, event.messageID
            );
        }
        if (raihan === "off") {
            autoChatThreads.delete(event.threadID);
            annoyingThreads.delete(event.threadID);
            replyQueues.delete(event.threadID);
            rateBuckets.delete(event.threadID);
            return api.sendMessage("🛑 All Bby modes OFF in this thread.", event.threadID, event.messageID);
        }

        if (!args[0]) {
            const ran = ["Bolo baby", "hum", "type help baby", "type !baby hi"];
            return api.sendMessage(ran[Math.floor(Math.random() * ran.length)], event.threadID, event.messageID);
        }

        if (isAdminAsk(raihan)) {
            return api.sendMessage("Raihan", event.threadID, event.messageID);
        }

        if (args[0] === 'remove') {
            const fina = raihan.replace("remove ", "");
            const dat = (await axios.get(`${link}?remove=${fina}&senderID=${uid}`)).data.message;
            return api.sendMessage(toFancy(dat), event.threadID, event.messageID);
        }

        if (args[0] === 'rm' && raihan.includes('-')) {
            const [fi, f] = raihan.replace("rm ", "").split(/\s*-\s*/);
            const da = (await axios.get(`${link}?remove=${fi}&index=${f}`)).data.message;
            return api.sendMessage(toFancy(da), event.threadID, event.messageID);
        }

        if (args[0] === 'list') {
            if (args[1] === 'all') {
                const data = (await axios.get(`${link}?list=all`)).data;
                const limit = parseInt(args[2]) || 100;
                const limited = data?.teacher?.teacherList?.slice(0, limit);
                const teachers = await Promise.all(limited.map(async (item) => {
                    const number = Object.keys(item)[0];
                    const value = item[number];
                    const name = await usersData.getName(number).catch(() => number) || "Not found";
                    return { name, value };
                }));
                teachers.sort((a, b) => b.value - a.value);
                const output = teachers.map((t, i) => `${i + 1}/ ${t.name}: ${t.value}`).join('\n');
                return api.sendMessage(`Total Teach = ${data.length}\n👑 | List of Teachers of baby\n${output}`, event.threadID, event.messageID);
            } else {
                const d = (await axios.get(`${link}?list=all`)).data;
                return api.sendMessage(`❇️ | Total Teach = ${d.length || "api off"}\n♻️ | Total Response = ${d.responseLength || "api off"}`, event.threadID, event.messageID);
            }
        }

        if (args[0] === 'msg') {
            const fuk = raihan.replace("msg ", "");
            const d = (await axios.get(`${link}?list=${fuk}`)).data.data;
            return api.sendMessage(`Message ${fuk} = ${toFancy(d)}`, event.threadID, event.messageID);
        }

        if (args[0] === 'edit') {
            const command = raihan.split(/\s*-\s*/)[1];
            if (command.length < 2) return api.sendMessage('❌ | Invalid format! Use edit [YourMessage] - [NewReply]', event.threadID, event.messageID);
            const dA = (await axios.get(`${link}?edit=${args[1]}&replace=${command}&senderID=${uid}`)).data.message;
            return api.sendMessage(`changed ${toFancy(dA)}`, event.threadID, event.messageID);
        }

        if (args[0] === 'teach' && args[1] !== 'amar' && args[1] !== 'react') {
            [comd, command] = raihan.split(/\s*-\s*/);
            final = comd.replace("teach ", "");
            if (command.length < 2) return api.sendMessage('❌ | Invalid format!', event.threadID, event.messageID);
            const re = await axios.get(`${link}?teach=${final}&reply=${command}&senderID=${uid}&threadID=${event.threadID}`);
            const tex = re.data.message;
            const teacher = (await usersData.get(re.data.teacher)).name;
            return api.sendMessage(`✅ Replies added ${toFancy(tex)}\nTeacher: ${teacher}\nTeachs: ${re.data.teachs}`, event.threadID, event.messageID);
        }

        if (args[0] === 'teach' && args[1] === 'amar') {
            [comd, command] = raihan.split(/\s*-\s*/);
            final = comd.replace("teach ", "");
            if (command.length < 2) return api.sendMessage('❌ | Invalid format!', event.threadID, event.messageID);
            const tex = (await axios.get(`${link}?teach=${final}&senderID=${uid}&reply=${command}&key=intro`)).data.message;
            return api.sendMessage(`✅ Replies added ${toFancy(tex)}`, event.threadID, event.messageID);
        }

        if (args[0] === 'teach' && args[1] === 'react') {
            [comd, command] = raihan.split(/\s*-\s*/);
            final = comd.replace("teach react ", "");
            if (command.length < 2) return api.sendMessage('❌ | Invalid format!', event.threadID, event.messageID);
            const tex = (await axios.get(`${link}?teach=${final}&react=${command}`)).data.message;
            return api.sendMessage(`✅ Replies added ${toFancy(tex)}`, event.threadID, event.messageID);
        }

        if (raihan.includes('amar name ki') || raihan.includes('amr nam ki') || raihan.includes('amar nam ki') || raihan.includes('amr name ki') || raihan.includes('whats my name')) {
            const data = (await axios.get(`${link}?text=amar name ki&senderID=${uid}&key=intro`)).data.reply;
            return api.sendMessage(toFancy(data), event.threadID, event.messageID);
        }

        const d = toFancy((await axios.get(`${link}?text=${raihan}&senderID=${uid}&font=1`)).data.reply);
        api.sendMessage(d, event.threadID, (error, info) => {
            if (!error && info && info.messageID) {
                global.GoatBot.onReply.set(info.messageID, {
                    commandName: "bby",
                    type: "reply",
                    messageID: info.messageID,
                    author: event.senderID,
                    chainDepth: 1,
                    d,
                    apiUrl: link
                });
            }
        }, event.messageID);

    } catch (e) {
        console.log(e);
        api.sendMessage("Check console for error", event.threadID, event.messageID);
    }
};

module.exports.onReply = async ({ api, event, Reply }) => {
    if (isBotMessage(api, event)) return;
    if (isStale(event)) return;

    try {
        if (event.type !== "message_reply") return;

        const body = event.body || "";
        if (!body.trim()) return;

        if (isAdminAsk(body)) {
            return api.sendMessage("Raihan", event.threadID, event.messageID);
        }

        if (isSenderCoolingDown(event.threadID, event.senderID)) return;

        const repliedTo = event.messageReply && event.messageReply.messageID;
        const parentEntry = repliedTo ? global.GoatBot.onReply.get(repliedTo) : null;

        if (parentEntry && parentEntry.chainDepth >= 2) {
            return;
        }

        const newDepth = ((parentEntry && parentEntry.chainDepth) || 0) + 1;

        markUserAutoUsed(event.threadID, event.senderID);

        enqueueReply(api, event, body, event.senderID, newDepth);
    } catch (err) {
        return api.sendMessage(`Error: ${err.message}`, event.threadID, event.messageID);
    }
};

module.exports.onChat = async ({ api, event, message }) => {
    try {
        if (isBotMessage(api, event)) return;
        if (isStale(event)) return;

        const body = event.body ? event.body.toLowerCase().trim() : "";
        if (!body) return;

        if (isAdminAsk(body)) {
            return api.sendMessage("Raihan", event.threadID, event.messageID);
        }

        const repliedTo = event.messageReply && event.messageReply.messageID;
        const isReplyChain = repliedTo && global.GoatBot.onReply.has(repliedTo);
        if (isReplyChain) return;

        if (GLOBAL_ANNOYING || annoyingThreads.has(event.threadID)) {
            if (/^[!\/.#$%^&*\-+~]/.test(body)) return;
            if (body.length < 1) return;

            if (hasUserUsedAuto(event.threadID, event.senderID)) return;

            if (isSenderCoolingDown(event.threadID, event.senderID)) return;

            markUserAutoUsed(event.threadID, event.senderID);

            enqueueReply(api, event, body, event.senderID, 1);
            return;
        }

        if (autoChatThreads.has(event.threadID)) return;

        const triggers = ["baby", "bby", "bot", "jan", "babu", "janu", "hina", "raihan", "okhey"];
        const hit = triggers.find(t => body === t || body.startsWith(t + " "));
        if (!hit) return;

        if (isSenderCoolingDown(event.threadID, event.senderID)) return;

        const arr = body.slice(hit.length).trim();
        const randomReplies = ["😚", "Yes 😀, I am here", "What's up?", "Bolo jaan ki korte panmr jonno"];

        if (!arr) {
            await api.sendMessage(
                randomReplies[Math.floor(Math.random() * randomReplies.length)],
                event.threadID,
                (error, info) => {
                    if (!info) return message.reply("info obj not found");
                    global.GoatBot.onReply.set(info.messageID, {
                        commandName: "bby",
                        type: "reply",
                        messageID: info.messageID,
                        author: event.senderID,
                        chainDepth: 1
                    });
                },
                event.messageID
            );
            return;
        }

        const a = toFancy((await axios.get(
            `${await baseApiUrl()}/baby?text=${encodeURIComponent(arr)}&senderID=${event.senderID}&font=1`
        )).data.reply);

        await api.sendMessage(a, event.threadID, (error, info) => {
            if (!error && info && info.messageID) {
                global.GoatBot.onReply.set(info.messageID, {
                    commandName: "bby",
                    type: "reply",
                    messageID: info.messageID,
                    author: event.senderID,
                    chainDepth: 1,
                    a
                });
            }
        }, event.messageID);
    } catch (err) {
        return api.sendMessage(`Error: ${err.message}`, event.threadID, event.messageID);
    }
};
