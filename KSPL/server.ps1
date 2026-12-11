param(
  [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions

$csSource = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

public class KsplDb
{
    private const int SQLITE_OK = 0;
    private const int SQLITE_ROW = 100;
    private const int SQLITE_DONE = 101;
    private const int SQLITE_OPEN_READWRITE = 0x00000002;
    private const int SQLITE_OPEN_CREATE = 0x00000004;
    private static readonly IntPtr SQLITE_TRANSIENT = new IntPtr(-1);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr sqlite3_libversion();

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_open_v2(IntPtr filename, out IntPtr ppDb, int flags, IntPtr zVfs);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_close(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr sqlite3_errmsg(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_prepare_v2(IntPtr db, IntPtr zSql, int nByte, out IntPtr ppStmt, IntPtr pzTail);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_step(IntPtr stmt);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_finalize(IntPtr stmt);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_bind_text(IntPtr stmt, int idx, IntPtr val, int nBytes, IntPtr destructor);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_bind_int(IntPtr stmt, int idx, int val);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_bind_double(IntPtr stmt, int idx, double val);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_bind_null(IntPtr stmt, int idx);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_column_type(IntPtr stmt, int col);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr sqlite3_column_text(IntPtr stmt, int col);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_column_bytes(IntPtr stmt, int col);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_column_int(IntPtr stmt, int col);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern double sqlite3_column_double(IntPtr stmt, int col);

    private readonly string _dbPath;

    public KsplDb(string dbPath)
    {
        _dbPath = dbPath;
        EnsureSchema();
    }

    public string DbPath { get { return _dbPath; } }

    public string Version()
    {
        return Marshal.PtrToStringAnsi(sqlite3_libversion()) ?? "3.x";
    }

    private IntPtr Open()
    {
        byte[] pathBytes = Encoding.UTF8.GetBytes(_dbPath + "\0");
        IntPtr pathPtr = Marshal.AllocHGlobal(pathBytes.Length);
        try
        {
            Marshal.Copy(pathBytes, 0, pathPtr, pathBytes.Length);
            IntPtr db;
            int rc = sqlite3_open_v2(pathPtr, out db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, IntPtr.Zero);
            if (rc != SQLITE_OK)
            {
                string msg = db != IntPtr.Zero ? (Marshal.PtrToStringAnsi(sqlite3_errmsg(db)) ?? "open failed") : "open failed";
                if (db != IntPtr.Zero) sqlite3_close(db);
                throw new Exception("SQLite open error: " + msg);
            }
            Exec(db, "PRAGMA journal_mode=WAL;");
            Exec(db, "PRAGMA foreign_keys=ON;");
            Exec(db, "PRAGMA busy_timeout=5000;");
            return db;
        }
        finally
        {
            Marshal.FreeHGlobal(pathPtr);
        }
    }

    private IntPtr Prepare(IntPtr db, string sql)
    {
        byte[] sqlBytes = Encoding.UTF8.GetBytes(sql);
        IntPtr sqlPtr = Marshal.AllocHGlobal(sqlBytes.Length + 1);
        try
        {
            Marshal.Copy(sqlBytes, 0, sqlPtr, sqlBytes.Length);
            Marshal.WriteByte(sqlPtr, sqlBytes.Length, 0);
            IntPtr stmt;
            int rc = sqlite3_prepare_v2(db, sqlPtr, sqlBytes.Length, out stmt, IntPtr.Zero);
            if (rc != SQLITE_OK)
            {
                string msg = Marshal.PtrToStringAnsi(sqlite3_errmsg(db)) ?? sql;
                throw new Exception("SQLite prepare error: " + msg);
            }
            return stmt;
        }
        finally
        {
            Marshal.FreeHGlobal(sqlPtr);
        }
    }

    private void Bind(IntPtr stmt, int idx, object val)
    {
        if (val == null)
        {
            sqlite3_bind_null(stmt, idx);
            return;
        }
        if (val is bool)
        {
            sqlite3_bind_int(stmt, idx, (bool)val ? 1 : 0);
            return;
        }
        if (val is int || val is long)
        {
            sqlite3_bind_int(stmt, idx, Convert.ToInt32(val));
            return;
        }
        if (val is double || val is float || val is decimal)
        {
            sqlite3_bind_double(stmt, idx, Convert.ToDouble(val));
            return;
        }
        string s = val.ToString();
        byte[] bytes = Encoding.UTF8.GetBytes(s);
        IntPtr ptr = Marshal.AllocHGlobal(Math.Max(1, bytes.Length));
        try
        {
            if (bytes.Length > 0) Marshal.Copy(bytes, 0, ptr, bytes.Length);
            sqlite3_bind_text(stmt, idx, ptr, bytes.Length, SQLITE_TRANSIENT);
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
    }

    private void Exec(IntPtr db, string sql, params object[] args)
    {
        IntPtr stmt = Prepare(db, sql);
        try
        {
            for (int i = 0; i < args.Length; i++) Bind(stmt, i + 1, args[i]);
            int rc = sqlite3_step(stmt);
            if (rc != SQLITE_DONE && rc != SQLITE_ROW)
            {
                string msg = Marshal.PtrToStringAnsi(sqlite3_errmsg(db)) ?? sql;
                throw new Exception("SQLite exec error: " + msg);
            }
        }
        finally
        {
            sqlite3_finalize(stmt);
        }
    }

    private string ColStr(IntPtr stmt, int col)
    {
        if (sqlite3_column_type(stmt, col) == 5) return null;
        int len = sqlite3_column_bytes(stmt, col);
        if (len <= 0) return "";
        IntPtr ptr = sqlite3_column_text(stmt, col);
        if (ptr == IntPtr.Zero) return "";
        byte[] buf = new byte[len];
        Marshal.Copy(ptr, buf, 0, len);
        return Encoding.UTF8.GetString(buf);
    }

    private int? ColIntNull(IntPtr stmt, int col)
    {
        if (sqlite3_column_type(stmt, col) == 5) return null;
        return sqlite3_column_int(stmt, col);
    }

    private void EnsureSchema()
    {
        IntPtr db = Open();
        try
        {
            Exec(db, @"CREATE TABLE IF NOT EXISTS tournament_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                name TEXT NOT NULL,
                season TEXT NOT NULL,
                logo TEXT NOT NULL,
                theme_json TEXT NOT NULL,
                admin_pin TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS admin_devices (
                device_id TEXT PRIMARY KEY,
                slot INTEGER NOT NULL,
                device_name TEXT NOT NULL,
                claimed_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS teams (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                short_name TEXT NOT NULL,
                color TEXT NOT NULL,
                logo TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS players (
                id TEXT PRIMARY KEY,
                team_id TEXT NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                jersey INTEGER,
                is_captain INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY(team_id) REFERENCES teams(id) ON DELETE CASCADE
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS matches (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                team_a_id TEXT NOT NULL,
                team_b_id TEXT NOT NULL,
                overs_limit INTEGER NOT NULL,
                toss_winner_id TEXT,
                toss_decision TEXT,
                current_innings_index INTEGER NOT NULL DEFAULT 0,
                target INTEGER,
                status TEXT NOT NULL,
                winner_team_id TEXT,
                result_text TEXT NOT NULL DEFAULT '',
                started_at TEXT,
                completed_at TEXT,
                innings_json TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS points_adjustments (
                team_id TEXT PRIMARY KEY,
                played INTEGER NOT NULL DEFAULT 0,
                won INTEGER NOT NULL DEFAULT 0,
                lost INTEGER NOT NULL DEFAULT 0,
                tied INTEGER NOT NULL DEFAULT 0,
                bonus_points INTEGER NOT NULL DEFAULT 0,
                nrr_offset REAL NOT NULL DEFAULT 0
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS ball_events (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                innings_index INTEGER NOT NULL,
                over_num INTEGER NOT NULL,
                ball_in_over INTEGER,
                label TEXT NOT NULL,
                runs INTEGER NOT NULL,
                bat_runs INTEGER NOT NULL,
                extra_type TEXT,
                is_wicket INTEGER NOT NULL DEFAULT 0,
                is_legal INTEGER NOT NULL DEFAULT 1,
                recorded_by_slot INTEGER NOT NULL DEFAULT 1
            )");
            Exec(db, @"CREATE TABLE IF NOT EXISTS app_kv (
                k TEXT PRIMARY KEY,
                v TEXT NOT NULL
            )");
        }
        finally
        {
            sqlite3_close(db);
        }
    }

    public bool HasData()
    {
        IntPtr db = Open();
        try
        {
            IntPtr stmt = Prepare(db, "SELECT COUNT(*) FROM tournament_settings");
            try
            {
                return sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 0) > 0;
            }
            finally { sqlite3_finalize(stmt); }
        }
        finally { sqlite3_close(db); }
    }

    private int CountTable(IntPtr db, string table)
    {
        IntPtr stmt = Prepare(db, "SELECT COUNT(*) FROM " + table);
        try
        {
            return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : 0;
        }
        finally { sqlite3_finalize(stmt); }
    }

    public Dictionary<string, object> GetInfo()
    {
        IntPtr db = Open();
        try
        {
            Dictionary<string, object> counts = new Dictionary<string, object>();
            counts["teams"] = CountTable(db, "teams");
            counts["players"] = CountTable(db, "players");
            counts["matches"] = CountTable(db, "matches");
            counts["ballEvents"] = CountTable(db, "ball_events");
            counts["adminDevices"] = CountTable(db, "admin_devices");

            long sizeBytes = File.Exists(_dbPath) ? new FileInfo(_dbPath).Length : 0;
            Dictionary<string, object> info = new Dictionary<string, object>();
            info["engine"] = "SQLite (winsqlite3.dll)";
            info["version"] = Version();
            info["file"] = "data/kspl.db";
            info["sizeBytes"] = sizeBytes;
            info["counts"] = counts;
            return info;
        }
        finally { sqlite3_close(db); }
    }

    public byte[] CreateSnapshotBytes()
    {
        string tmp = _dbPath + ".snap";
        if (File.Exists(tmp)) File.Delete(tmp);
        IntPtr db = Open();
        try
        {
            Exec(db, "VACUUM INTO ?", tmp);
        }
        finally
        {
            sqlite3_close(db);
        }
        byte[] bytes = File.ReadAllBytes(tmp);
        try { File.Delete(tmp); } catch { }
        return bytes;
    }

    public void SaveAll(Dictionary<string, object> state, JavaScriptSerializer ser)
    {
        IntPtr db = Open();
        try
        {
            Exec(db, "BEGIN IMMEDIATE;");
            try
            {
                Dictionary<string, object> t = state["tournament"] as Dictionary<string, object>;
                Exec(db, @"INSERT OR REPLACE INTO tournament_settings (id, name, season, logo, theme_json, admin_pin, updated_at)
                           VALUES (1, ?, ?, ?, ?, ?, ?)",
                    t["name"], t["season"], t["logo"], ser.Serialize(t["theme"]), t["adminPin"] ?? "", state["updatedAt"]);

                Exec(db, "DELETE FROM admin_devices");
                ArrayList devs = state["adminDevices"] as ArrayList ?? new ArrayList();
                foreach (object o in devs)
                {
                    Dictionary<string, object> d = o as Dictionary<string, object>;
                    if (d == null) continue;
                    Exec(db, "INSERT INTO admin_devices (device_id, slot, device_name, claimed_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
                        d["deviceId"], Convert.ToInt32(d["slot"]), d["deviceName"], d["claimedAt"], d["lastSeenAt"]);
                }

                Exec(db, "DELETE FROM players");
                Exec(db, "DELETE FROM teams");
                ArrayList teams = state["teams"] as ArrayList ?? new ArrayList();
                for (int ti = 0; ti < teams.Count; ti++)
                {
                    Dictionary<string, object> team = teams[ti] as Dictionary<string, object>;
                    if (team == null) continue;
                    Exec(db, "INSERT INTO teams (id, name, short_name, color, logo, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
                        team["id"], team["name"], team["shortName"], team["color"] ?? "#E2C063", team["logo"] ?? "", ti);
                    ArrayList players = team["players"] as ArrayList ?? new ArrayList();
                    for (int pi = 0; pi < players.Count; pi++)
                    {
                        Dictionary<string, object> p = players[pi] as Dictionary<string, object>;
                        if (p == null) continue;
                        object jerseyVal = p.ContainsKey("jersey") && p["jersey"] != null ? (object)Convert.ToInt32(p["jersey"]) : null;
                        Exec(db, "INSERT INTO players (id, team_id, name, role, jersey, is_captain, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
                            p["id"], team["id"], p["name"], p["role"] ?? "All-Rounder", jerseyVal, Convert.ToBoolean(p["isCaptain"]) ? 1 : 0, pi);
                    }
                }

                Exec(db, "DELETE FROM ball_events");
                Exec(db, "DELETE FROM matches");
                HashSet<string> seenMatchIds = new HashSet<string>();

                ArrayList completed = state["completedMatches"] as ArrayList ?? new ArrayList();
                for (int ci = 0; ci < completed.Count; ci++)
                {
                    Dictionary<string, object> cm = completed[ci] as Dictionary<string, object>;
                    if (cm == null) continue;
                    string mid = cm["id"].ToString();
                    if (seenMatchIds.Contains(mid)) continue;
                    seenMatchIds.Add(mid);
                    Exec(db, @"INSERT INTO matches (id, title, team_a_id, team_b_id, overs_limit, toss_winner_id, toss_decision,
                               current_innings_index, target, status, winner_team_id, result_text, started_at, completed_at, innings_json, is_active, sort_order)
                               VALUES (?, ?, ?, ?, ?, NULL, NULL, 1, NULL, 'completed', ?, ?, NULL, ?, ?, 0, ?)",
                        mid, "", cm["teamAId"], cm["teamBId"], Convert.ToInt32(cm["oversLimit"] ?? 6),
                        cm["winnerTeamId"], cm["resultText"] ?? "", cm["completedAt"], ser.Serialize(cm["inningsSummary"]), ci);
                }

                Dictionary<string, object> active = state["match"] as Dictionary<string, object>;
                if (active != null)
                {
                    string mid = active["id"].ToString();
                    if (!seenMatchIds.Contains(mid))
                    {
                        Exec(db, @"INSERT INTO matches (id, title, team_a_id, team_b_id, overs_limit, toss_winner_id, toss_decision,
                                   current_innings_index, target, status, winner_team_id, result_text, started_at, completed_at, innings_json, is_active, sort_order)
                                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, -1)",
                            mid, active["title"] ?? "", active["teamAId"], active["teamBId"], Convert.ToInt32(active["oversLimit"]),
                            active["tossWinnerId"], active["tossDecision"], Convert.ToInt32(active["currentInningsIndex"] ?? 0),
                            active["target"] != null ? (object)Convert.ToInt32(active["target"]) : null,
                            active["status"] ?? "live", active["winnerTeamId"], active["resultText"] ?? "",
                            active["startedAt"], null, ser.Serialize(active["innings"]));
                    }

                    ArrayList inns = active["innings"] as ArrayList ?? new ArrayList();
                    for (int ii = 0; ii < inns.Count; ii++)
                    {
                        Dictionary<string, object> inn = inns[ii] as Dictionary<string, object>;
                        if (inn == null) continue;
                        ArrayList balls = inn["ballHistory"] as ArrayList ?? new ArrayList();
                        foreach (object bo in balls)
                        {
                            Dictionary<string, object> b = bo as Dictionary<string, object>;
                            if (b == null) continue;
                            Exec(db, @"INSERT OR REPLACE INTO ball_events (id, match_id, innings_index, over_num, ball_in_over, label, runs, bat_runs, extra_type, is_wicket, is_legal, recorded_by_slot)
                                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                                b["id"], mid, ii, Convert.ToInt32(b["over"] ?? 0),
                                b["ballInOver"] != null ? (object)Convert.ToInt32(b["ballInOver"]) : null,
                                b["label"] ?? "", Convert.ToInt32(b["runs"] ?? 0), Convert.ToInt32(b["batRuns"] ?? 0),
                                b["extraType"], Convert.ToBoolean(b["isWicket"]) ? 1 : 0, Convert.ToBoolean(b["isLegalDelivery"]) ? 1 : 0,
                                Convert.ToInt32(b["recordedBySlot"] ?? 1));
                        }
                    }
                }

                Exec(db, "DELETE FROM points_adjustments");
                Dictionary<string, object> adjs = state["pointsAdjustments"] as Dictionary<string, object>;
                if (adjs != null)
                {
                    foreach (KeyValuePair<string, object> kv in adjs)
                    {
                        Dictionary<string, object> adj = kv.Value as Dictionary<string, object>;
                        if (adj == null) continue;
                        Exec(db, @"INSERT INTO points_adjustments (team_id, played, won, lost, tied, bonus_points, nrr_offset)
                                   VALUES (?, ?, ?, ?, ?, ?, ?)",
                            kv.Key, Convert.ToInt32(adj["played"] ?? 0), Convert.ToInt32(adj["won"] ?? 0),
                            Convert.ToInt32(adj["lost"] ?? 0), Convert.ToInt32(adj["tied"] ?? 0),
                            Convert.ToInt32(adj["bonusPoints"] ?? 0), Convert.ToDouble(adj["nrrOffset"] ?? 0));
                    }
                }

                Exec(db, "INSERT OR REPLACE INTO app_kv (k, v) VALUES ('activeMatch', ?)", ser.Serialize(active));
                Exec(db, "INSERT OR REPLACE INTO app_kv (k, v) VALUES ('undoStack', ?)", ser.Serialize(state["undoStack"] ?? new ArrayList()));
                Exec(db, "INSERT OR REPLACE INTO app_kv (k, v) VALUES ('lastEvent', ?)", ser.Serialize(state["lastEvent"]));

                Exec(db, "COMMIT;");
            }
            catch
            {
                try { Exec(db, "ROLLBACK;"); } catch { }
                throw;
            }
        }
        finally
        {
            sqlite3_close(db);
        }
    }

    public Dictionary<string, object> LoadAll(JavaScriptSerializer ser)
    {
        IntPtr db = Open();
        try
        {
            Dictionary<string, object> state = new Dictionary<string, object>();

            // Tournament settings
            IntPtr stT = Prepare(db, "SELECT name, season, logo, theme_json, admin_pin, updated_at FROM tournament_settings WHERE id = 1");
            try
            {
                if (sqlite3_step(stT) == SQLITE_ROW)
                {
                    Dictionary<string, object> t = new Dictionary<string, object>();
                    t["name"] = ColStr(stT, 0);
                    t["season"] = ColStr(stT, 1);
                    t["logo"] = ColStr(stT, 2);
                    t["theme"] = ser.DeserializeObject(ColStr(stT, 3));
                    t["adminPin"] = ColStr(stT, 4);
                    state["tournament"] = t;
                    state["updatedAt"] = ColStr(stT, 5);
                }
            }
            finally { sqlite3_finalize(stT); }

            // Admin devices
            ArrayList devs = new ArrayList();
            IntPtr stD = Prepare(db, "SELECT device_id, slot, device_name, claimed_at, last_seen_at FROM admin_devices ORDER BY slot ASC");
            try
            {
                while (sqlite3_step(stD) == SQLITE_ROW)
                {
                    Dictionary<string, object> d = new Dictionary<string, object>();
                    d["deviceId"] = ColStr(stD, 0);
                    d["slot"] = sqlite3_column_int(stD, 1);
                    d["deviceName"] = ColStr(stD, 2);
                    d["claimedAt"] = ColStr(stD, 3);
                    d["lastSeenAt"] = ColStr(stD, 4);
                    devs.Add(d);
                }
            }
            finally { sqlite3_finalize(stD); }
            state["adminDevices"] = devs;

            // Teams & players
            ArrayList teams = new ArrayList();
            Dictionary<string, ArrayList> playersByTeam = new Dictionary<string, ArrayList>();
            IntPtr stP = Prepare(db, "SELECT id, team_id, name, role, jersey, is_captain FROM players ORDER BY sort_order ASC");
            try
            {
                while (sqlite3_step(stP) == SQLITE_ROW)
                {
                    string tid = ColStr(stP, 1);
                    if (!playersByTeam.ContainsKey(tid)) playersByTeam[tid] = new ArrayList();
                    Dictionary<string, object> p = new Dictionary<string, object>();
                    p["id"] = ColStr(stP, 0);
                    p["name"] = ColStr(stP, 2);
                    p["role"] = ColStr(stP, 3);
                    int? j = ColIntNull(stP, 4);
                    p["jersey"] = j.HasValue ? (object)j.Value : null;
                    p["isCaptain"] = sqlite3_column_int(stP, 5) == 1;
                    playersByTeam[tid].Add(p);
                }
            }
            finally { sqlite3_finalize(stP); }

            IntPtr stTeam = Prepare(db, "SELECT id, name, short_name, color, logo FROM teams ORDER BY sort_order ASC");
            try
            {
                while (sqlite3_step(stTeam) == SQLITE_ROW)
                {
                    string tid = ColStr(stTeam, 0);
                    Dictionary<string, object> tm = new Dictionary<string, object>();
                    tm["id"] = tid;
                    tm["name"] = ColStr(stTeam, 1);
                    tm["shortName"] = ColStr(stTeam, 2);
                    tm["color"] = ColStr(stTeam, 3);
                    tm["logo"] = ColStr(stTeam, 4);
                    tm["players"] = playersByTeam.ContainsKey(tid) ? playersByTeam[tid] : new ArrayList();
                    teams.Add(tm);
                }
            }
            finally { sqlite3_finalize(stTeam); }
            state["teams"] = teams;

            // Active & completed matches
            state["match"] = null;
            ArrayList completed = new ArrayList();
            IntPtr stM = Prepare(db, @"SELECT id, title, team_a_id, team_b_id, overs_limit, toss_winner_id, toss_decision,
                                       current_innings_index, target, status, winner_team_id, result_text, started_at, completed_at, innings_json, is_active
                                       FROM matches ORDER BY sort_order ASC");
            try
            {
                while (sqlite3_step(stM) == SQLITE_ROW)
                {
                    bool isActive = sqlite3_column_int(stM, 15) == 1;
                    if (isActive)
                    {
                        Dictionary<string, object> m = new Dictionary<string, object>();
                        m["id"] = ColStr(stM, 0);
                        m["title"] = ColStr(stM, 1);
                        m["teamAId"] = ColStr(stM, 2);
                        m["teamBId"] = ColStr(stM, 3);
                        m["oversLimit"] = sqlite3_column_int(stM, 4);
                        m["tossWinnerId"] = ColStr(stM, 5);
                        m["tossDecision"] = ColStr(stM, 6);
                        m["currentInningsIndex"] = sqlite3_column_int(stM, 7);
                        int? tgt = ColIntNull(stM, 8);
                        m["target"] = tgt.HasValue ? (object)tgt.Value : null;
                        m["status"] = ColStr(stM, 9);
                        m["winnerTeamId"] = ColStr(stM, 10);
                        m["resultText"] = ColStr(stM, 11);
                        m["startedAt"] = ColStr(stM, 12);
                        m["innings"] = ser.DeserializeObject(ColStr(stM, 14));
                        state["match"] = m;
                    }
                    else
                    {
                        Dictionary<string, object> cm = new Dictionary<string, object>();
                        cm["id"] = ColStr(stM, 0);
                        cm["teamAId"] = ColStr(stM, 2);
                        cm["teamBId"] = ColStr(stM, 3);
                        cm["oversLimit"] = sqlite3_column_int(stM, 4);
                        cm["winnerTeamId"] = ColStr(stM, 10);
                        cm["resultText"] = ColStr(stM, 11);
                        cm["completedAt"] = ColStr(stM, 13);
                        cm["inningsSummary"] = ser.DeserializeObject(ColStr(stM, 14));
                        completed.Add(cm);
                    }
                }
            }
            finally { sqlite3_finalize(stM); }
            state["completedMatches"] = completed;

            // Points adjustments
            Dictionary<string, object> adjs = new Dictionary<string, object>();
            IntPtr stA = Prepare(db, "SELECT team_id, played, won, lost, tied, bonus_points, nrr_offset FROM points_adjustments");
            try
            {
                while (sqlite3_step(stA) == SQLITE_ROW)
                {
                    Dictionary<string, object> a = new Dictionary<string, object>();
                    a["played"] = sqlite3_column_int(stA, 1);
                    a["won"] = sqlite3_column_int(stA, 2);
                    a["lost"] = sqlite3_column_int(stA, 3);
                    a["tied"] = sqlite3_column_int(stA, 4);
                    a["bonusPoints"] = sqlite3_column_int(stA, 5);
                    a["nrrOffset"] = sqlite3_column_double(stA, 6);
                    adjs[ColStr(stA, 0)] = a;
                }
            }
            finally { sqlite3_finalize(stA); }
            state["pointsAdjustments"] = adjs;

            // KV: activeMatch, undoStack & lastEvent
            state["undoStack"] = new ArrayList();
            state["lastEvent"] = null;
            IntPtr stKv = Prepare(db, "SELECT k, v FROM app_kv");
            try
            {
                while (sqlite3_step(stKv) == SQLITE_ROW)
                {
                    string k = ColStr(stKv, 0);
                    string v = ColStr(stKv, 1);
                    if (k == "activeMatch" && state["match"] == null) state["match"] = ser.DeserializeObject(v);
                    else if (k == "undoStack") state["undoStack"] = ser.DeserializeObject(v);
                    else if (k == "lastEvent") state["lastEvent"] = ser.DeserializeObject(v);
                }
            }
            finally { sqlite3_finalize(stKv); }

            return state;
        }
        finally { sqlite3_close(db); }
    }
}

public class KsplServer
{
    private const int MAX_ADMIN_DEVICES = 2;
    private readonly string _rootDir;
    private readonly string _publicDir;
    private readonly string _dataDir;
    private readonly string _dataFile;
    private readonly KsplDb _db;
    private readonly int _port;
    private readonly object _lock = new object();
    private readonly List<HttpListenerResponse> _sseClients = new List<HttpListenerResponse>();
    private Dictionary<string, object> _state;

    public KsplServer(string rootDir, int port)
    {
        _rootDir = rootDir;
        _publicDir = Path.Combine(rootDir, "public");
        _dataDir = Path.Combine(rootDir, "data");
        if (!Directory.Exists(_dataDir)) Directory.CreateDirectory(_dataDir);
        _dataFile = Path.Combine(_dataDir, "tournament.json");
        _db = new KsplDb(Path.Combine(_dataDir, "kspl.db"));
        _port = port;
        _state = LoadOrCreateState();
    }

    private JavaScriptSerializer CreateSerializer()
    {
        JavaScriptSerializer ser = new JavaScriptSerializer();
        ser.MaxJsonLength = 32 * 1024 * 1024;
        return ser;
    }

    private object DeepClone(object obj)
    {
        JavaScriptSerializer ser = CreateSerializer();
        return ser.DeserializeObject(ser.Serialize(obj));
    }

    private Dictionary<string, object> Dict(object obj)
    {
        return obj as Dictionary<string, object>;
    }

    private ArrayList ListOf(object obj)
    {
        if (obj is ArrayList) return (ArrayList)obj;
        if (obj is object[]) return new ArrayList((object[])obj);
        return new ArrayList();
    }

    private string Str(Dictionary<string, object> d, string key, string fallback)
    {
        if (d == null || !d.ContainsKey(key) || d[key] == null) return fallback;
        return d[key].ToString();
    }

    private int IntVal(Dictionary<string, object> d, string key, int fallback)
    {
        if (d == null || !d.ContainsKey(key) || d[key] == null) return fallback;
        try { return Convert.ToInt32(d[key]); } catch { return fallback; }
    }

    private bool BoolVal(Dictionary<string, object> d, string key, bool fallback)
    {
        if (d == null || !d.ContainsKey(key) || d[key] == null) return fallback;
        try { return Convert.ToBoolean(d[key]); } catch { return fallback; }
    }

    private Dictionary<string, object> DefaultTheme()
    {
        Dictionary<string, object> t = new Dictionary<string, object>();
        t["primary"] = "#0A2240";
        t["primaryDark"] = "#061529";
        t["surface"] = "#0F2A4D";
        t["secondary"] = "#FDF6D8";
        t["accent"] = "#E2C063";
        t["accentText"] = "#0A2240";
        t["textOnPrimary"] = "#FDF6D8";
        return t;
    }

    private Dictionary<string, object> MakePlayer(string id, string name, string role, int jersey, bool isCap)
    {
        Dictionary<string, object> p = new Dictionary<string, object>();
        p["id"] = id;
        p["name"] = name;
        p["role"] = role;
        p["jersey"] = jersey;
        p["isCaptain"] = isCap;
        return p;
    }

    private Dictionary<string, object> CreateInitialState()
    {
        Dictionary<string, object> tournament = new Dictionary<string, object>();
        tournament["name"] = "Koshti Salvi Premier League";
        tournament["season"] = "Season 3";
        tournament["logo"] = "/assets/kspl-logo.jpg";
        tournament["theme"] = DefaultTheme();
        tournament["adminPin"] = "";

        Dictionary<string, object> t1 = new Dictionary<string, object>();
        t1["id"] = "team-kspl-royals";
        t1["name"] = "Salvi Royals";
        t1["shortName"] = "SLR";
        t1["color"] = "#E2C063";
        t1["logo"] = "";
        t1["players"] = new ArrayList {
            MakePlayer("p-slr-1", "Aarav Koshti", "Batsman", 7, true),
            MakePlayer("p-slr-2", "Rohan Salvi", "Wicketkeeper", 18, false),
            MakePlayer("p-slr-3", "Vikram Patil", "All-Rounder", 12, false),
            MakePlayer("p-slr-4", "Siddharth Joshi", "Bowler", 24, false),
            MakePlayer("p-slr-5", "Karan More", "Bowler", 99, false),
            MakePlayer("p-slr-6", "Omkar Desai", "Batsman", 45, false)
        };

        Dictionary<string, object> t2 = new Dictionary<string, object>();
        t2["id"] = "team-kspl-strikers";
        t2["name"] = "Koshti Strikers";
        t2["shortName"] = "KSS";
        t2["color"] = "#5EC2F2";
        t2["logo"] = "";
        t2["players"] = new ArrayList {
            MakePlayer("p-kss-1", "Pratik Salvi", "All-Rounder", 10, true),
            MakePlayer("p-kss-2", "Nikhil Shinde", "Batsman", 33, false),
            MakePlayer("p-kss-3", "Aditya Kulkarni", "Wicketkeeper", 1, false),
            MakePlayer("p-kss-4", "Mayur Jadhav", "Bowler", 14, false),
            MakePlayer("p-kss-5", "Tejas Sawant", "Bowler", 55, false),
            MakePlayer("p-kss-6", "Yash Pawar", "Batsman", 21, false)
        };

        Dictionary<string, object> s = new Dictionary<string, object>();
        s["tournament"] = tournament;
        s["adminDevices"] = new ArrayList();
        s["teams"] = new ArrayList { t1, t2 };
        s["match"] = null;
        s["completedMatches"] = new ArrayList();
        s["pointsAdjustments"] = new Dictionary<string, object>();
        s["undoStack"] = new ArrayList();
        s["lastEvent"] = null;
        s["updatedAt"] = DateTime.UtcNow.ToString("o");
        return s;
    }

    private void NormalizeLists(Dictionary<string, object> s)
    {
        s["adminDevices"] = ListOf(s.ContainsKey("adminDevices") ? s["adminDevices"] : null);
        s["teams"] = ListOf(s.ContainsKey("teams") ? s["teams"] : null);
        foreach (object item in (ArrayList)s["teams"])
        {
            Dictionary<string, object> team = Dict(item);
            if (team != null)
            {
                team["players"] = ListOf(team.ContainsKey("players") ? team["players"] : null);
            }
        }
        s["completedMatches"] = ListOf(s.ContainsKey("completedMatches") ? s["completedMatches"] : null);
        if (!s.ContainsKey("pointsAdjustments") || Dict(s["pointsAdjustments"]) == null)
        {
            s["pointsAdjustments"] = new Dictionary<string, object>();
        }
        s["undoStack"] = ListOf(s.ContainsKey("undoStack") ? s["undoStack"] : null);
        Dictionary<string, object> m = Dict(s.ContainsKey("match") ? s["match"] : null);
        if (m != null)
        {
            m["innings"] = ListOf(m.ContainsKey("innings") ? m["innings"] : null);
            foreach (object innObj in (ArrayList)m["innings"])
            {
                Dictionary<string, object> inn = Dict(innObj);
                if (inn != null)
                {
                    inn["currentOverBalls"] = ListOf(inn.ContainsKey("currentOverBalls") ? inn["currentOverBalls"] : null);
                    inn["ballHistory"] = ListOf(inn.ContainsKey("ballHistory") ? inn["ballHistory"] : null);
                }
            }
        }
    }

    private Dictionary<string, object> LoadOrCreateState()
    {
        if (!Directory.Exists(_dataDir)) Directory.CreateDirectory(_dataDir);
        JavaScriptSerializer ser = CreateSerializer();
        if (_db.HasData())
        {
            Dictionary<string, object> loaded = _db.LoadAll(ser);
            NormalizeLists(loaded);
            return loaded;
        }
        if (File.Exists(_dataFile))
        {
            try
            {
                string raw = File.ReadAllText(_dataFile, Encoding.UTF8);
                Dictionary<string, object> parsed = Dict(ser.DeserializeObject(raw));
                if (parsed != null)
                {
                    NormalizeLists(parsed);
                    _db.SaveAll(parsed, ser);
                    Console.WriteLine("  [DB] Migrated existing tournament.json into SQLite (data/kspl.db).");
                    return parsed;
                }
            }
            catch { }
        }
        Dictionary<string, object> init = CreateInitialState();
        _db.SaveAll(init, ser);
        return init;
    }

    private void SaveState()
    {
        _state["updatedAt"] = DateTime.UtcNow.ToString("o");
        _db.SaveAll(_state, CreateSerializer());
    }

    private Dictionary<string, object> GetPublicState()
    {
        Dictionary<string, object> t = Dict(_state["tournament"]);
        Dictionary<string, object> pubT = new Dictionary<string, object>();
        pubT["name"] = Str(t, "name", "Koshti Salvi Premier League");
        pubT["season"] = Str(t, "season", "Season 3");
        pubT["logo"] = Str(t, "logo", "/assets/kspl-logo.jpg");
        pubT["theme"] = t.ContainsKey("theme") ? t["theme"] : DefaultTheme();
        pubT["hasPin"] = !string.IsNullOrEmpty(Str(t, "adminPin", ""));

        ArrayList pubDevices = new ArrayList();
        foreach (object o in ListOf(_state["adminDevices"]))
        {
            Dictionary<string, object> d = Dict(o);
            if (d == null) continue;
            Dictionary<string, object> pd = new Dictionary<string, object>();
            pd["slot"] = d["slot"];
            pd["deviceId"] = d["deviceId"];
            pd["deviceName"] = d["deviceName"];
            pd["claimedAt"] = d["claimedAt"];
            pd["lastSeenAt"] = d["lastSeenAt"];
            pubDevices.Add(pd);
        }

        Dictionary<string, object> pub = new Dictionary<string, object>();
        pub["tournament"] = pubT;
        pub["adminDevices"] = pubDevices;
        pub["maxAdminDevices"] = MAX_ADMIN_DEVICES;
        pub["teams"] = _state["teams"];
        pub["match"] = _state["match"];
        pub["completedMatches"] = _state["completedMatches"];
        pub["pointsAdjustments"] = _state.ContainsKey("pointsAdjustments") ? _state["pointsAdjustments"] : new Dictionary<string, object>();
        pub["canUndo"] = ListOf(_state["undoStack"]).Count > 0;
        pub["lastEvent"] = _state["lastEvent"];
        pub["updatedAt"] = _state["updatedAt"];
        return pub;
    }

    private void Broadcast(string eventType)
    {
        Dictionary<string, object> wrapper = new Dictionary<string, object>();
        wrapper["type"] = eventType;
        wrapper["data"] = GetPublicState();
        string payload = CreateSerializer().Serialize(wrapper);
        byte[] bytes = Encoding.UTF8.GetBytes("event: " + eventType + "\ndata: " + payload + "\n\n");

        lock (_sseClients)
        {
            for (int i = _sseClients.Count - 1; i >= 0; i--)
            {
                HttpListenerResponse client = _sseClients[i];
                try
                {
                    client.OutputStream.Write(bytes, 0, bytes.Length);
                    client.OutputStream.Flush();
                }
                catch
                {
                    try { client.Close(); } catch { }
                    _sseClients.RemoveAt(i);
                }
            }
        }
    }

    private void SendJson(HttpListenerResponse res, int statusCode, object body)
    {
        string json = CreateSerializer().Serialize(body);
        byte[] bytes = Encoding.UTF8.GetBytes(json);
        res.StatusCode = statusCode;
        res.ContentType = "application/json; charset=utf-8";
        res.Headers["Cache-Control"] = "no-store";
        res.ContentLength64 = bytes.Length;
        res.OutputStream.Write(bytes, 0, bytes.Length);
        res.OutputStream.Close();
    }

    private Dictionary<string, object> ReadJsonBody(HttpListenerRequest req)
    {
        using (StreamReader reader = new StreamReader(req.InputStream, Encoding.UTF8))
        {
            string raw = reader.ReadToEnd();
            if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
            Dictionary<string, object> obj = Dict(CreateSerializer().DeserializeObject(raw));
            return obj != null ? obj : new Dictionary<string, object>();
        }
    }

    private Dictionary<string, object> ErrorBody(string code, string msg)
    {
        Dictionary<string, object> d = new Dictionary<string, object>();
        d["error"] = code;
        d["message"] = msg;
        return d;
    }

    private string GetDeviceId(HttpListenerRequest req)
    {
        string id = req.Headers["x-device-id"];
        return id != null ? id.Trim() : "";
    }

    private Dictionary<string, object> FindDevice(string deviceId)
    {
        foreach (object o in ListOf(_state["adminDevices"]))
        {
            Dictionary<string, object> d = Dict(o);
            if (d != null && Str(d, "deviceId", "") == deviceId) return d;
        }
        return null;
    }

    private Dictionary<string, object> RequireAuthorizedDevice(HttpListenerRequest req, HttpListenerResponse res)
    {
        string deviceId = GetDeviceId(req);
        if (string.IsNullOrEmpty(deviceId))
        {
            SendJson(res, 403, ErrorBody("DEVICE_ID_MISSING", "Missing device identifier. Open Admin console to claim a slot."));
            return null;
        }
        Dictionary<string, object> found = FindDevice(deviceId);
        if (found == null)
        {
            Dictionary<string, object> err = ErrorBody("DEVICE_NOT_AUTHORIZED", "This device is not one of the 2 active scorer devices.");
            err["adminDevices"] = _state["adminDevices"];
            SendJson(res, 403, err);
            return null;
        }
        found["lastSeenAt"] = DateTime.UtcNow.ToString("o");
        return found;
    }

    private Dictionary<string, object> FindTeam(string teamId)
    {
        foreach (object o in ListOf(_state["teams"]))
        {
            Dictionary<string, object> t = Dict(o);
            if (t != null && Str(t, "id", "") == teamId) return t;
        }
        return null;
    }

    private Dictionary<string, object> FindPlayer(Dictionary<string, object> team, string playerId)
    {
        if (team == null || string.IsNullOrEmpty(playerId)) return null;
        foreach (object o in ListOf(team["players"]))
        {
            Dictionary<string, object> p = Dict(o);
            if (p != null && Str(p, "id", "") == playerId) return p;
        }
        return null;
    }

    private Dictionary<string, object> CreateInnings(string batId, string bowlId)
    {
        Dictionary<string, object> extras = new Dictionary<string, object>();
        extras["wides"] = 0;
        extras["noBalls"] = 0;
        extras["byes"] = 0;
        extras["legByes"] = 0;
        extras["total"] = 0;

        Dictionary<string, object> inn = new Dictionary<string, object>();
        inn["battingTeamId"] = batId;
        inn["bowlingTeamId"] = bowlId;
        inn["runs"] = 0;
        inn["wickets"] = 0;
        inn["legalBalls"] = 0;
        inn["extras"] = extras;
        inn["strikerId"] = null;
        inn["nonStrikerId"] = null;
        inn["bowlerId"] = null;
        inn["lastBowlerId"] = null;
        inn["batsmen"] = new Dictionary<string, object>();
        inn["bowlers"] = new Dictionary<string, object>();
        inn["currentOverBalls"] = new ArrayList();
        inn["ballHistory"] = new ArrayList();
        inn["completed"] = false;
        return inn;
    }

    private Dictionary<string, object> EnsureBatsmanStat(Dictionary<string, object> inn, string playerId)
    {
        Dictionary<string, object> batsmen = Dict(inn["batsmen"]);
        if (!batsmen.ContainsKey(playerId) || Dict(batsmen[playerId]) == null)
        {
            Dictionary<string, object> st = new Dictionary<string, object>();
            st["runs"] = 0;
            st["balls"] = 0;
            st["fours"] = 0;
            st["sixes"] = 0;
            st["out"] = false;
            st["dismissalText"] = "not out";
            batsmen[playerId] = st;
        }
        return Dict(batsmen[playerId]);
    }

    private Dictionary<string, object> EnsureBowlerStat(Dictionary<string, object> inn, string playerId)
    {
        Dictionary<string, object> bowlers = Dict(inn["bowlers"]);
        if (!bowlers.ContainsKey(playerId) || Dict(bowlers[playerId]) == null)
        {
            Dictionary<string, object> st = new Dictionary<string, object>();
            st["legalBalls"] = 0;
            st["maidens"] = 0;
            st["runs"] = 0;
            st["wickets"] = 0;
            st["currentOverRuns"] = 0;
            bowlers[playerId] = st;
        }
        return Dict(bowlers[playerId]);
    }

    private void PushUndoSnapshot()
    {
        if (_state["match"] == null) return;
        ArrayList stack = ListOf(_state["undoStack"]);
        Dictionary<string, object> snap = new Dictionary<string, object>();
        snap["match"] = DeepClone(_state["match"]);
        snap["lastEvent"] = _state["lastEvent"] != null ? DeepClone(_state["lastEvent"]) : null;
        stack.Add(snap);
        if (stack.Count > 300) stack.RemoveAt(0);
        _state["undoStack"] = stack;
    }

    private void SwapStrike(Dictionary<string, object> inn)
    {
        object tmp = inn["strikerId"];
        inn["strikerId"] = inn["nonStrikerId"];
        inn["nonStrikerId"] = tmp;
    }

    private int GetMaxWickets(Dictionary<string, object> inn)
    {
        Dictionary<string, object> team = FindTeam(Str(inn, "battingTeamId", ""));
        int squadSize = team != null ? ListOf(team["players"]).Count : 11;
        return Math.Max(1, Math.Min(10, squadSize - 1));
    }

    private void ArchiveCompletedMatch(Dictionary<string, object> match)
    {
        string matchId = Str(match, "id", "");
        ArrayList completed = ListOf(_state["completedMatches"]);
        foreach (object o in completed)
        {
            Dictionary<string, object> cm = Dict(o);
            if (cm != null && Str(cm, "id", "") == matchId) return;
        }
        ArrayList summary = new ArrayList();
        foreach (object io in ListOf(match["innings"]))
        {
            Dictionary<string, object> inn = Dict(io);
            Dictionary<string, object> s = new Dictionary<string, object>();
            s["battingTeamId"] = inn["battingTeamId"];
            s["runs"] = inn["runs"];
            s["wickets"] = inn["wickets"];
            s["legalBalls"] = inn["legalBalls"];
            s["allOut"] = IntVal(inn, "wickets", 0) >= GetMaxWickets(inn);
            summary.Add(s);
        }
        Dictionary<string, object> entry = new Dictionary<string, object>();
        entry["id"] = matchId;
        entry["teamAId"] = match["teamAId"];
        entry["teamBId"] = match["teamBId"];
        entry["oversLimit"] = match["oversLimit"];
        entry["resultText"] = match["resultText"];
        entry["winnerTeamId"] = match["winnerTeamId"];
        entry["completedAt"] = DateTime.UtcNow.ToString("o");
        entry["inningsSummary"] = summary;
        completed.Insert(0, entry);
        _state["completedMatches"] = completed;
    }

    private void FinalizeInningsOrMatch(Dictionary<string, object> match, int idx)
    {
        ArrayList inningsList = ListOf(match["innings"]);
        Dictionary<string, object> inn = Dict(inningsList[idx]);
        int maxWickets = GetMaxWickets(inn);
        int maxBalls = IntVal(match, "oversLimit", 6) * 6;
        int runs = IntVal(inn, "runs", 0);
        int wickets = IntVal(inn, "wickets", 0);
        int legalBalls = IntVal(inn, "legalBalls", 0);
        Dictionary<string, object> batTeam = FindTeam(Str(inn, "battingTeamId", ""));
        Dictionary<string, object> bowlTeam = FindTeam(Str(inn, "bowlingTeamId", ""));
        string batName = batTeam != null ? Str(batTeam, "name", "Team 1") : "Team 1";
        string bowlName = bowlTeam != null ? Str(bowlTeam, "name", "Team 2") : "Team 2";

        if (idx == 0)
        {
            if (wickets >= maxWickets || legalBalls >= maxBalls)
            {
                inn["completed"] = true;
                int target = runs + 1;
                match["target"] = target;
                match["status"] = "innings_break";
                match["resultText"] = string.Format("{0} scored {1}/{2}. Target: {3}", batName, runs, wickets, target);
            }
            return;
        }

        int targetScore = IntVal(match, "target", 0);
        if (runs >= targetScore)
        {
            inn["completed"] = true;
            match["status"] = "completed";
            int wicketsLeft = Math.Max(1, maxWickets - wickets);
            match["winnerTeamId"] = inn["battingTeamId"];
            match["resultText"] = string.Format("{0} won by {1} wicket{2}!", batName, wicketsLeft, wicketsLeft == 1 ? "" : "s");
            ArchiveCompletedMatch(match);
        }
        else if (wickets >= maxWickets || legalBalls >= maxBalls)
        {
            inn["completed"] = true;
            match["status"] = "completed";
            if (runs == targetScore - 1)
            {
                match["winnerTeamId"] = null;
                match["resultText"] = "Match Tied!";
            }
            else
            {
                int margin = targetScore - 1 - runs;
                match["winnerTeamId"] = inn["bowlingTeamId"];
                match["resultText"] = string.Format("{0} won by {1} run{2}!", bowlName, margin, margin == 1 ? "" : "s");
            }
            ArchiveCompletedMatch(match);
        }
    }

    private void HandleApi(HttpListenerContext ctx)
    {
        HttpListenerRequest req = ctx.Request;
        HttpListenerResponse res = ctx.Response;
        string path = req.Url.AbsolutePath;
        string method = req.HttpMethod.ToUpperInvariant();

        if (method == "GET" && path == "/api/state")
        {
            lock (_lock) { SendJson(res, 200, GetPublicState()); }
            return;
        }

        if (method == "GET" && path == "/api/db/info")
        {
            lock (_lock) { SendJson(res, 200, _db.GetInfo()); }
            return;
        }

        if (method == "GET" && path == "/api/db/download")
        {
            byte[] snap;
            lock (_lock) { snap = _db.CreateSnapshotBytes(); }
            res.StatusCode = 200;
            res.ContentType = "application/octet-stream";
            res.Headers["Content-Disposition"] = "attachment; filename=\"kspl.db\"";
            res.Headers["Cache-Control"] = "no-store";
            res.ContentLength64 = snap.Length;
            res.OutputStream.Write(snap, 0, snap.Length);
            res.OutputStream.Close();
            return;
        }

        if (method == "GET" && path == "/api/db/export")
        {
            string json;
            lock (_lock) { json = CreateSerializer().Serialize(_state); }
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            res.StatusCode = 200;
            res.ContentType = "application/json; charset=utf-8";
            res.Headers["Content-Disposition"] = "attachment; filename=\"kspl-backup.json\"";
            res.Headers["Cache-Control"] = "no-store";
            res.ContentLength64 = bytes.Length;
            res.OutputStream.Write(bytes, 0, bytes.Length);
            res.OutputStream.Close();
            return;
        }

        if (method == "GET" && path == "/api/events")
        {
            res.StatusCode = 200;
            res.ContentType = "text/event-stream";
            res.Headers["Cache-Control"] = "no-cache";
            res.SendChunked = true;
            string initJson;
            lock (_lock)
            {
                Dictionary<string, object> w = new Dictionary<string, object>();
                w["type"] = "init";
                w["data"] = GetPublicState();
                initJson = CreateSerializer().Serialize(w);
            }
            byte[] initBytes = Encoding.UTF8.GetBytes("event: init\ndata: " + initJson + "\n\n");
            res.OutputStream.Write(initBytes, 0, initBytes.Length);
            res.OutputStream.Flush();
            lock (_sseClients) { _sseClients.Add(res); }
            return;
        }

        if (method == "POST" && path == "/api/admin/claim")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                string deviceId = Str(body, "deviceId", GetDeviceId(req)).Trim();
                if (string.IsNullOrEmpty(deviceId))
                {
                    SendJson(res, 400, ErrorBody("INVALID_DEVICE_ID", "Device ID is required."));
                    return;
                }
                string deviceName = Str(body, "deviceName", "Scorer Device").Trim();
                if (deviceName.Length > 48) deviceName = deviceName.Substring(0, 48);
                if (string.IsNullOrEmpty(deviceName)) deviceName = "Scorer Device";
                string pin = Str(body, "pin", "");

                Dictionary<string, object> tour = Dict(_state["tournament"]);
                string savedPin = Str(tour, "adminPin", "");
                Dictionary<string, object> existing = FindDevice(deviceId);
                if (!string.IsNullOrEmpty(savedPin) && pin != savedPin && existing == null)
                {
                    Dictionary<string, object> err = ErrorBody("INVALID_PIN", "Incorrect Admin PIN.");
                    err["hasPin"] = true;
                    err["adminDevices"] = _state["adminDevices"];
                    SendJson(res, 401, err);
                    return;
                }

                string now = DateTime.UtcNow.ToString("o");
                if (existing != null)
                {
                    existing["deviceName"] = deviceName;
                    existing["lastSeenAt"] = now;
                    SaveState();
                    Broadcast("devices_updated");
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["authorized"] = true;
                    ok["slot"] = existing["slot"];
                    ok["devices"] = _state["adminDevices"];
                    ok["maxAdminDevices"] = MAX_ADMIN_DEVICES;
                    SendJson(res, 200, ok);
                    return;
                }

                ArrayList devices = ListOf(_state["adminDevices"]);
                if (devices.Count >= MAX_ADMIN_DEVICES)
                {
                    Dictionary<string, object> err = ErrorBody("DEVICE_LIMIT_REACHED", "Live scoring is locked to 2 active devices. Release a slot from an active device to take control.");
                    err["authorized"] = false;
                    err["hasPin"] = !string.IsNullOrEmpty(savedPin);
                    err["devices"] = devices;
                    err["maxAdminDevices"] = MAX_ADMIN_DEVICES;
                    SendJson(res, 403, err);
                    return;
                }

                bool slot1Taken = false;
                foreach (object o in devices)
                {
                    Dictionary<string, object> d = Dict(o);
                    if (d != null && IntVal(d, "slot", 0) == 1) slot1Taken = true;
                }
                int slot = slot1Taken ? 2 : 1;
                Dictionary<string, object> newDev = new Dictionary<string, object>();
                newDev["slot"] = slot;
                newDev["deviceId"] = deviceId;
                newDev["deviceName"] = deviceName;
                newDev["claimedAt"] = now;
                newDev["lastSeenAt"] = now;
                devices.Add(newDev);
                _state["adminDevices"] = devices;
                SaveState();
                Broadcast("devices_updated");

                Dictionary<string, object> resp = new Dictionary<string, object>();
                resp["authorized"] = true;
                resp["slot"] = slot;
                resp["devices"] = devices;
                resp["maxAdminDevices"] = MAX_ADMIN_DEVICES;
                SendJson(res, 200, resp);
            }
            return;
        }

        if (method == "POST" && path == "/api/admin/heartbeat")
        {
            lock (_lock)
            {
                Dictionary<string, object> dev = RequireAuthorizedDevice(req, res);
                if (dev == null) return;
                SaveState();
                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["ok"] = true;
                ok["slot"] = dev["slot"];
                ok["devices"] = _state["adminDevices"];
                SendJson(res, 200, ok);
            }
            return;
        }

        if (method == "POST" && path == "/api/admin/release")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                string callerId = GetDeviceId(req);
                string targetId = Str(body, "targetDeviceId", callerId).Trim();
                string pin = Str(body, "pin", "");
                Dictionary<string, object> tour = Dict(_state["tournament"]);
                string savedPin = Str(tour, "adminPin", "");
                bool callerAuth = FindDevice(callerId) != null;
                bool pinOverride = !string.IsNullOrEmpty(savedPin) && pin == savedPin;

                if (!callerAuth && !pinOverride)
                {
                    SendJson(res, 403, ErrorBody("NOT_ALLOWED", "Only an active scorer device (or Admin PIN) can release a scorer slot."));
                    return;
                }

                ArrayList kept = new ArrayList();
                bool removed = false;
                foreach (object o in ListOf(_state["adminDevices"]))
                {
                    Dictionary<string, object> d = Dict(o);
                    if (d != null && Str(d, "deviceId", "") == targetId) removed = true;
                    else if (d != null) kept.Add(d);
                }
                _state["adminDevices"] = kept;
                if (removed)
                {
                    SaveState();
                    Broadcast("devices_updated");
                }
                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["ok"] = true;
                ok["devices"] = kept;
                ok["maxAdminDevices"] = MAX_ADMIN_DEVICES;
                SendJson(res, 200, ok);
            }
            return;
        }

        if (method == "PUT" && path == "/api/tournament/branding")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> tour = Dict(_state["tournament"]);
                string name = Str(body, "name", "").Trim();
                if (!string.IsNullOrEmpty(name)) tour["name"] = name.Length > 80 ? name.Substring(0, 80) : name;
                if (body.ContainsKey("season") && body["season"] != null) tour["season"] = body["season"].ToString().Trim();
                string logo = Str(body, "logo", "").Trim();
                if (!string.IsNullOrEmpty(logo)) tour["logo"] = logo;
                Dictionary<string, object> themeIn = Dict(body.ContainsKey("theme") ? body["theme"] : null);
                if (themeIn != null)
                {
                    Dictionary<string, object> themeCur = Dict(tour["theme"]);
                    if (themeCur == null) themeCur = DefaultTheme();
                    foreach (KeyValuePair<string, object> kv in themeIn) themeCur[kv.Key] = kv.Value;
                    tour["theme"] = themeCur;
                }
                if (BoolVal(body, "clearAdminPin", false))
                {
                    tour["adminPin"] = "";
                }
                else
                {
                    string newPin = Str(body, "adminPin", "").Trim();
                    if (!string.IsNullOrEmpty(newPin)) tour["adminPin"] = newPin.Length > 20 ? newPin.Substring(0, 20) : newPin;
                }
                SaveState();
                Broadcast("branding_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/teams")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                string name = Str(body, "name", "").Trim();
                if (string.IsNullOrEmpty(name))
                {
                    SendJson(res, 400, ErrorBody("TEAM_NAME_REQUIRED", "Team name is required."));
                    return;
                }
                string shortName = Str(body, "shortName", "").Trim().ToUpperInvariant();
                if (shortName.Length > 5) shortName = shortName.Substring(0, 5);
                if (string.IsNullOrEmpty(shortName))
                {
                    shortName = name.Length >= 3 ? name.Substring(0, 3).ToUpperInvariant() : name.ToUpperInvariant();
                }
                Dictionary<string, object> team = new Dictionary<string, object>();
                team["id"] = "team-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                team["name"] = name.Length > 50 ? name.Substring(0, 50) : name;
                team["shortName"] = shortName;
                team["color"] = Str(body, "color", "#E2C063").Trim();
                team["logo"] = Str(body, "logo", "");
                team["players"] = new ArrayList();
                ListOf(_state["teams"]).Add(team);
                SaveState();
                Broadcast("teams_updated");
                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["team"] = team;
                ok["state"] = GetPublicState();
                SendJson(res, 201, ok);
            }
            return;
        }

        Match mTeam = Regex.Match(path, "^/api/teams/([^/]+)$");
        if (mTeam.Success)
        {
            string teamId = Uri.UnescapeDataString(mTeam.Groups[1].Value);
            if (method == "PUT")
            {
                Dictionary<string, object> body = ReadJsonBody(req);
                lock (_lock)
                {
                    if (RequireAuthorizedDevice(req, res) == null) return;
                    Dictionary<string, object> team = FindTeam(teamId);
                    if (team == null) { SendJson(res, 404, ErrorBody("TEAM_NOT_FOUND", "Team not found.")); return; }
                    string name = Str(body, "name", "").Trim();
                    if (!string.IsNullOrEmpty(name)) team["name"] = name.Length > 50 ? name.Substring(0, 50) : name;
                    string sn = Str(body, "shortName", "").Trim().ToUpperInvariant();
                    if (!string.IsNullOrEmpty(sn)) team["shortName"] = sn.Length > 5 ? sn.Substring(0, 5) : sn;
                    string col = Str(body, "color", "").Trim();
                    if (!string.IsNullOrEmpty(col)) team["color"] = col;
                    if (body.ContainsKey("logo") && body["logo"] != null) team["logo"] = body["logo"].ToString();
                    SaveState();
                    Broadcast("teams_updated");
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["team"] = team;
                    ok["state"] = GetPublicState();
                    SendJson(res, 200, ok);
                }
                return;
            }
            if (method == "DELETE")
            {
                lock (_lock)
                {
                    if (RequireAuthorizedDevice(req, res) == null) return;
                    Dictionary<string, object> match = Dict(_state["match"]);
                    if (match != null && Str(match, "status", "") != "completed" &&
                        (Str(match, "teamAId", "") == teamId || Str(match, "teamBId", "") == teamId))
                    {
                        SendJson(res, 400, ErrorBody("TEAM_IN_ACTIVE_MATCH", "End the active match before deleting a playing team."));
                        return;
                    }
                    ArrayList kept = new ArrayList();
                    foreach (object o in ListOf(_state["teams"]))
                    {
                        Dictionary<string, object> t = Dict(o);
                        if (t != null && Str(t, "id", "") != teamId) kept.Add(t);
                    }
                    _state["teams"] = kept;
                    SaveState();
                    Broadcast("teams_updated");
                    SendJson(res, 200, GetPublicState());
                }
                return;
            }
        }

        Match mAddPlayer = Regex.Match(path, "^/api/teams/([^/]+)/players$");
        if (mAddPlayer.Success && method == "POST")
        {
            string teamId = Uri.UnescapeDataString(mAddPlayer.Groups[1].Value);
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> team = FindTeam(teamId);
                if (team == null) { SendJson(res, 404, ErrorBody("TEAM_NOT_FOUND", "Team not found.")); return; }
                string name = Str(body, "name", "").Trim();
                if (string.IsNullOrEmpty(name)) { SendJson(res, 400, ErrorBody("PLAYER_NAME_REQUIRED", "Player name is required.")); return; }
                bool isCap = BoolVal(body, "isCaptain", false);
                ArrayList players = ListOf(team["players"]);
                if (isCap)
                {
                    foreach (object po in players)
                    {
                        Dictionary<string, object> pd = Dict(po);
                        if (pd != null) pd["isCaptain"] = false;
                    }
                }
                Dictionary<string, object> p = new Dictionary<string, object>();
                p["id"] = "p-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                p["name"] = name.Length > 50 ? name.Substring(0, 50) : name;
                p["role"] = Str(body, "role", "All-Rounder").Trim();
                string jStr = Str(body, "jersey", "").Trim();
                p["jersey"] = string.IsNullOrEmpty(jStr) ? null : (object)IntVal(body, "jersey", 0);
                p["isCaptain"] = isCap;
                players.Add(p);
                team["players"] = players;
                SaveState();
                Broadcast("teams_updated");
                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["player"] = p;
                ok["state"] = GetPublicState();
                SendJson(res, 201, ok);
            }
            return;
        }

        Match mPlayer = Regex.Match(path, "^/api/teams/([^/]+)/players/([^/]+)$");
        if (mPlayer.Success)
        {
            string teamId = Uri.UnescapeDataString(mPlayer.Groups[1].Value);
            string playerId = Uri.UnescapeDataString(mPlayer.Groups[2].Value);
            if (method == "PUT")
            {
                Dictionary<string, object> body = ReadJsonBody(req);
                lock (_lock)
                {
                    if (RequireAuthorizedDevice(req, res) == null) return;
                    Dictionary<string, object> team = FindTeam(teamId);
                    Dictionary<string, object> player = FindPlayer(team, playerId);
                    if (player == null) { SendJson(res, 404, ErrorBody("PLAYER_NOT_FOUND", "Player not found.")); return; }
                    string name = Str(body, "name", "").Trim();
                    if (!string.IsNullOrEmpty(name)) player["name"] = name.Length > 50 ? name.Substring(0, 50) : name;
                    string role = Str(body, "role", "").Trim();
                    if (!string.IsNullOrEmpty(role)) player["role"] = role;
                    if (body.ContainsKey("jersey"))
                    {
                        player["jersey"] = body["jersey"] == null || string.IsNullOrEmpty(body["jersey"].ToString()) ? null : (object)IntVal(body, "jersey", 0);
                    }
                    if (body.ContainsKey("isCaptain"))
                    {
                        bool isCap = BoolVal(body, "isCaptain", false);
                        if (isCap)
                        {
                            foreach (object po in ListOf(team["players"]))
                            {
                                Dictionary<string, object> pd = Dict(po);
                                if (pd != null) pd["isCaptain"] = false;
                            }
                        }
                        player["isCaptain"] = isCap;
                    }
                    SaveState();
                    Broadcast("teams_updated");
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["player"] = player;
                    ok["state"] = GetPublicState();
                    SendJson(res, 200, ok);
                }
                return;
            }
            if (method == "DELETE")
            {
                lock (_lock)
                {
                    if (RequireAuthorizedDevice(req, res) == null) return;
                    Dictionary<string, object> team = FindTeam(teamId);
                    if (team == null) { SendJson(res, 404, ErrorBody("TEAM_NOT_FOUND", "Team not found.")); return; }
                    ArrayList kept = new ArrayList();
                    foreach (object po in ListOf(team["players"]))
                    {
                        Dictionary<string, object> pd = Dict(po);
                        if (pd != null && Str(pd, "id", "") != playerId) kept.Add(pd);
                    }
                    team["players"] = kept;
                    SaveState();
                    Broadcast("teams_updated");
                    SendJson(res, 200, GetPublicState());
                }
                return;
            }
        }

        if (method == "POST" && path == "/api/match/setup")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> teamA = FindTeam(Str(body, "teamAId", ""));
                Dictionary<string, object> teamB = FindTeam(Str(body, "teamBId", ""));
                if (teamA == null || teamB == null || Str(teamA, "id", "") == Str(teamB, "id", ""))
                {
                    SendJson(res, 400, ErrorBody("INVALID_TEAMS", "Select two different teams."));
                    return;
                }
                if (ListOf(teamA["players"]).Count < 2 || ListOf(teamB["players"]).Count < 2)
                {
                    SendJson(res, 400, ErrorBody("NOT_ENOUGH_PLAYERS", "Both teams must have at least 2 players to start a match."));
                    return;
                }
                int oversLimit = Math.Max(1, Math.Min(50, IntVal(body, "oversLimit", 6)));
                string teamAId = Str(teamA, "id", "");
                string teamBId = Str(teamB, "id", "");
                string tossWinnerId = Str(body, "tossWinnerId", "") == teamBId ? teamBId : teamAId;
                string tossDecision = Str(body, "tossDecision", "") == "bowl" ? "bowl" : "bat";
                string firstBat = tossDecision == "bat" ? tossWinnerId : (tossWinnerId == teamAId ? teamBId : teamAId);
                string firstBowl = firstBat == teamAId ? teamBId : teamAId;

                _state["undoStack"] = new ArrayList();
                _state["lastEvent"] = null;

                Dictionary<string, object> inn0 = CreateInnings(firstBat, firstBowl);
                Dictionary<string, object> match = new Dictionary<string, object>();
                match["id"] = "match-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                match["title"] = Str(body, "title", Str(teamA, "shortName", "") + " vs " + Str(teamB, "shortName", "")).Trim();
                match["teamAId"] = teamAId;
                match["teamBId"] = teamBId;
                match["oversLimit"] = oversLimit;
                match["tossWinnerId"] = tossWinnerId;
                match["tossDecision"] = tossDecision;
                match["currentInningsIndex"] = 0;
                match["target"] = null;
                match["status"] = "live";
                match["winnerTeamId"] = null;
                match["resultText"] = "";
                match["startedAt"] = DateTime.UtcNow.ToString("o");
                match["innings"] = new ArrayList { inn0 };
                _state["match"] = match;

                SaveState();
                Broadcast("match_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/match/players")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> match = Dict(_state["match"]);
                if (match == null) { SendJson(res, 400, ErrorBody("NO_ACTIVE_MATCH", "No active match.")); return; }
                int idx = IntVal(match, "currentInningsIndex", 0);
                Dictionary<string, object> inn = Dict(ListOf(match["innings"])[idx]);
                PushUndoSnapshot();

                if (body.ContainsKey("strikerId"))
                {
                    string sId = body["strikerId"] != null ? body["strikerId"].ToString() : null;
                    inn["strikerId"] = string.IsNullOrEmpty(sId) ? null : sId;
                    if (!string.IsNullOrEmpty(sId)) EnsureBatsmanStat(inn, sId);
                }
                if (body.ContainsKey("nonStrikerId"))
                {
                    string nsId = body["nonStrikerId"] != null ? body["nonStrikerId"].ToString() : null;
                    inn["nonStrikerId"] = string.IsNullOrEmpty(nsId) ? null : nsId;
                    if (!string.IsNullOrEmpty(nsId)) EnsureBatsmanStat(inn, nsId);
                }
                if (body.ContainsKey("bowlerId"))
                {
                    string bId = body["bowlerId"] != null ? body["bowlerId"].ToString() : null;
                    inn["bowlerId"] = string.IsNullOrEmpty(bId) ? null : bId;
                    if (!string.IsNullOrEmpty(bId)) EnsureBowlerStat(inn, bId);
                }
                if (BoolVal(body, "swapStrike", false)) SwapStrike(inn);

                SaveState();
                Broadcast("score_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/match/ball")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                Dictionary<string, object> device = RequireAuthorizedDevice(req, res);
                if (device == null) return;
                Dictionary<string, object> match = Dict(_state["match"]);
                if (match == null || Str(match, "status", "") != "live")
                {
                    SendJson(res, 400, ErrorBody("MATCH_NOT_LIVE", "Match is not currently live."));
                    return;
                }
                int idx = IntVal(match, "currentInningsIndex", 0);
                Dictionary<string, object> inn = Dict(ListOf(match["innings"])[idx]);
                if (BoolVal(inn, "completed", false))
                {
                    SendJson(res, 400, ErrorBody("INNINGS_COMPLETED", "Current innings has already ended."));
                    return;
                }
                string strikerId = Str(inn, "strikerId", "");
                string nonStrikerId = Str(inn, "nonStrikerId", "");
                string bowlerId = Str(inn, "bowlerId", "");
                if (string.IsNullOrEmpty(strikerId) || string.IsNullOrEmpty(nonStrikerId) || string.IsNullOrEmpty(bowlerId))
                {
                    SendJson(res, 400, ErrorBody("PLAYERS_NOT_SELECTED", "Select Striker, Non-Striker, and Bowler before recording a ball."));
                    return;
                }

                PushUndoSnapshot();

                string extraType = Str(body, "extraType", "");
                if (string.IsNullOrEmpty(extraType)) extraType = null;
                int runsInput = Math.Max(0, Math.Min(7, IntVal(body, "runs", 0)));
                bool isWicket = BoolVal(body, "isWicket", false);
                string dismissalType = Str(body, "dismissalType", "Bowled");
                string outBatterRole = Str(body, "outBatterRole", "striker") == "nonStriker" ? "nonStriker" : "striker";

                Dictionary<string, object> strikerStat = EnsureBatsmanStat(inn, strikerId);
                Dictionary<string, object> bowlerStat = EnsureBowlerStat(inn, bowlerId);
                Dictionary<string, object> extras = Dict(inn["extras"]);

                bool isLegal = true;
                int teamRuns = 0;
                int bowlerRuns = 0;
                int batRuns = 0;
                string label = "";

                if (extraType == "WD")
                {
                    isLegal = false;
                    teamRuns = 1 + runsInput;
                    bowlerRuns = 1 + runsInput;
                    extras["wides"] = IntVal(extras, "wides", 0) + teamRuns;
                    extras["total"] = IntVal(extras, "total", 0) + teamRuns;
                    label = runsInput > 0 ? "WD+" + runsInput : "WD";
                }
                else if (extraType == "NB")
                {
                    isLegal = false;
                    batRuns = runsInput;
                    teamRuns = 1 + runsInput;
                    bowlerRuns = 1 + runsInput;
                    extras["noBalls"] = IntVal(extras, "noBalls", 0) + 1;
                    extras["total"] = IntVal(extras, "total", 0) + 1;
                    strikerStat["balls"] = IntVal(strikerStat, "balls", 0) + 1;
                    strikerStat["runs"] = IntVal(strikerStat, "runs", 0) + batRuns;
                    if (batRuns == 4) strikerStat["fours"] = IntVal(strikerStat, "fours", 0) + 1;
                    if (batRuns == 6) strikerStat["sixes"] = IntVal(strikerStat, "sixes", 0) + 1;
                    label = runsInput > 0 ? "NB+" + runsInput : "NB";
                }
                else if (extraType == "B" || extraType == "LB")
                {
                    isLegal = true;
                    teamRuns = runsInput;
                    strikerStat["balls"] = IntVal(strikerStat, "balls", 0) + 1;
                    string exKey = extraType == "B" ? "byes" : "legByes";
                    extras[exKey] = IntVal(extras, exKey, 0) + runsInput;
                    extras["total"] = IntVal(extras, "total", 0) + runsInput;
                    label = runsInput.ToString() + extraType;
                }
                else
                {
                    isLegal = true;
                    batRuns = runsInput;
                    teamRuns = runsInput;
                    bowlerRuns = runsInput;
                    strikerStat["balls"] = IntVal(strikerStat, "balls", 0) + 1;
                    strikerStat["runs"] = IntVal(strikerStat, "runs", 0) + batRuns;
                    if (batRuns == 4) strikerStat["fours"] = IntVal(strikerStat, "fours", 0) + 1;
                    if (batRuns == 6) strikerStat["sixes"] = IntVal(strikerStat, "sixes", 0) + 1;
                    label = batRuns.ToString();
                }

                inn["runs"] = IntVal(inn, "runs", 0) + teamRuns;
                bowlerStat["runs"] = IntVal(bowlerStat, "runs", 0) + bowlerRuns;
                bowlerStat["currentOverRuns"] = IntVal(bowlerStat, "currentOverRuns", 0) + bowlerRuns;

                if (isLegal)
                {
                    inn["legalBalls"] = IntVal(inn, "legalBalls", 0) + 1;
                    bowlerStat["legalBalls"] = IntVal(bowlerStat, "legalBalls", 0) + 1;
                }

                if (isWicket)
                {
                    inn["wickets"] = IntVal(inn, "wickets", 0) + 1;
                    string outId = outBatterRole == "nonStriker" ? nonStrikerId : strikerId;
                    Dictionary<string, object> outStat = EnsureBatsmanStat(inn, outId);
                    Dictionary<string, object> bowlTeam = FindTeam(Str(inn, "bowlingTeamId", ""));
                    Dictionary<string, object> bowlPlayer = FindPlayer(bowlTeam, bowlerId);
                    outStat["out"] = true;
                    outStat["dismissalText"] = dismissalType == "Run Out"
                        ? "run out"
                        : dismissalType.ToLowerInvariant() + " b " + (bowlPlayer != null ? Str(bowlPlayer, "name", "Bowler") : "Bowler");

                    if (dismissalType != "Run Out")
                    {
                        bowlerStat["wickets"] = IntVal(bowlerStat, "wickets", 0) + 1;
                    }
                    if (outBatterRole == "nonStriker") inn["nonStrikerId"] = null;
                    else inn["strikerId"] = null;
                    label = label == "0" ? "W" : label + "+W";
                }

                int runsForRot = (extraType == "WD" || extraType == "NB") ? runsInput : teamRuns;
                if (runsForRot % 2 == 1 && inn["strikerId"] != null && inn["nonStrikerId"] != null)
                {
                    SwapStrike(inn);
                }

                int legalNow = IntVal(inn, "legalBalls", 0);
                Dictionary<string, object> ballEv = new Dictionary<string, object>();
                ballEv["id"] = "b-" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                ballEv["label"] = label;
                ballEv["runs"] = teamRuns;
                ballEv["batRuns"] = batRuns;
                ballEv["extraType"] = extraType;
                ballEv["isWicket"] = isWicket;
                ballEv["isLegalDelivery"] = isLegal;
                ballEv["over"] = (legalNow - (isLegal ? 1 : 0)) / 6;
                ballEv["ballInOver"] = isLegal ? (object)(((legalNow - 1) % 6) + 1) : null;
                ballEv["recordedBySlot"] = device["slot"];

                ListOf(inn["currentOverBalls"]).Add(ballEv);
                ListOf(inn["ballHistory"]).Add(ballEv);

                if (isWicket || batRuns == 6 || batRuns == 4)
                {
                    Dictionary<string, object> hl = new Dictionary<string, object>();
                    hl["type"] = isWicket ? "WICKET" : (batRuns == 6 ? "SIX" : "FOUR");
                    hl["label"] = isWicket ? "WICKET!" : (batRuns == 6 ? "MAXIMUM SIX!" : "CRACKING FOUR!");
                    hl["at"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    _state["lastEvent"] = hl;
                }
                else
                {
                    _state["lastEvent"] = null;
                }

                if (isLegal && legalNow > 0 && legalNow % 6 == 0)
                {
                    if (IntVal(bowlerStat, "currentOverRuns", 0) == 0)
                    {
                        bowlerStat["maidens"] = IntVal(bowlerStat, "maidens", 0) + 1;
                    }
                    bowlerStat["currentOverRuns"] = 0;
                    inn["lastBowlerId"] = inn["bowlerId"];
                    inn["bowlerId"] = null;
                    inn["currentOverBalls"] = new ArrayList();
                    SwapStrike(inn);
                }

                FinalizeInningsOrMatch(match, idx);
                SaveState();
                Broadcast("score_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/match/undo")
        {
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                ArrayList stack = ListOf(_state["undoStack"]);
                if (stack.Count == 0)
                {
                    SendJson(res, 400, ErrorBody("NOTHING_TO_UNDO", "No recent ball or action to undo."));
                    return;
                }
                Dictionary<string, object> prev = Dict(stack[stack.Count - 1]);
                stack.RemoveAt(stack.Count - 1);
                _state["undoStack"] = stack;
                Dictionary<string, object> curMatch = Dict(_state["match"]);
                string prevId = curMatch != null ? Str(curMatch, "id", "") : "";
                _state["match"] = prev["match"];
                _state["lastEvent"] = prev["lastEvent"];
                NormalizeLists(_state);
                if (!string.IsNullOrEmpty(prevId))
                {
                    ArrayList keptCm = new ArrayList();
                    foreach (object o in ListOf(_state["completedMatches"]))
                    {
                        Dictionary<string, object> cm = Dict(o);
                        if (cm != null && Str(cm, "id", "") != prevId) keptCm.Add(cm);
                    }
                    _state["completedMatches"] = keptCm;
                }
                SaveState();
                Broadcast("score_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/match/next-innings")
        {
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> match = Dict(_state["match"]);
                if (match == null) { SendJson(res, 400, ErrorBody("NO_ACTIVE_MATCH", "No active match.")); return; }
                if (IntVal(match, "currentInningsIndex", 0) != 0)
                {
                    SendJson(res, 400, ErrorBody("ALREADY_SECOND_INNINGS", "Already in 2nd innings."));
                    return;
                }
                ArrayList inningsList = ListOf(match["innings"]);
                Dictionary<string, object> firstInn = Dict(inningsList[0]);
                firstInn["completed"] = true;
                int target = IntVal(firstInn, "runs", 0) + 1;
                match["target"] = target;
                match["currentInningsIndex"] = 1;
                inningsList.Add(CreateInnings(Str(firstInn, "bowlingTeamId", ""), Str(firstInn, "battingTeamId", "")));
                match["innings"] = inningsList;
                match["status"] = "live";
                match["resultText"] = "Target: " + target + " runs";
                _state["lastEvent"] = null;
                SaveState();
                Broadcast("match_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/match/end")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                Dictionary<string, object> match = Dict(_state["match"]);
                if (match == null) { SendJson(res, 400, ErrorBody("NO_ACTIVE_MATCH", "No active match.")); return; }
                match["status"] = "completed";
                ArrayList innList = ListOf(match["innings"]);
                if (match["winnerTeamId"] == null && innList.Count == 2)
                {
                    Dictionary<string, object> i0 = Dict(innList[0]);
                    Dictionary<string, object> i1 = Dict(innList[1]);
                    int r0 = IntVal(i0, "runs", 0);
                    int r1 = IntVal(i1, "runs", 0);
                    if (r0 > r1) match["winnerTeamId"] = i0["battingTeamId"];
                    else if (r1 > r0) match["winnerTeamId"] = i1["battingTeamId"];
                }
                string customRes = Str(body, "resultText", "").Trim();
                if (!string.IsNullOrEmpty(customRes)) match["resultText"] = customRes;
                else if (string.IsNullOrEmpty(Str(match, "resultText", ""))) match["resultText"] = "Match Completed";
                ArchiveCompletedMatch(match);
                SaveState();
                Broadcast("match_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "POST" && path == "/api/points/match")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                string teamAId = Str(body, "teamAId", "");
                string teamBId = Str(body, "teamBId", "");
                Dictionary<string, object> teamA = FindTeam(teamAId);
                Dictionary<string, object> teamB = FindTeam(teamBId);
                if (teamA == null || teamB == null || teamAId == teamBId)
                {
                    SendJson(res, 400, ErrorBody("INVALID_TEAMS", "Select two different teams."));
                    return;
                }
                int oversLimit = Math.Max(1, Math.Min(50, IntVal(body, "oversLimit", 6)));
                int runsA = Math.Max(0, IntVal(body, "runsA", 0));
                int wicketsA = Math.Max(0, Math.Min(10, IntVal(body, "wicketsA", 0)));
                int ballsA = Math.Max(0, IntVal(body, "ballsA", oversLimit * 6));
                bool allOutA = BoolVal(body, "allOutA", false);
                int runsB = Math.Max(0, IntVal(body, "runsB", 0));
                int wicketsB = Math.Max(0, Math.Min(10, IntVal(body, "wicketsB", 0)));
                int ballsB = Math.Max(0, IntVal(body, "ballsB", oversLimit * 6));
                bool allOutB = BoolVal(body, "allOutB", false);

                string winnerMode = Str(body, "winner", "auto");
                object winnerTeamId = null;
                string resultText = Str(body, "resultText", "").Trim();
                if (winnerMode == "tie")
                {
                    winnerTeamId = null;
                    if (string.IsNullOrEmpty(resultText)) resultText = "Match Tied / No Result";
                }
                else if (winnerMode == teamAId || winnerMode == teamBId)
                {
                    winnerTeamId = winnerMode;
                    string winName = winnerMode == teamAId ? Str(teamA, "name", "Team A") : Str(teamB, "name", "Team B");
                    if (string.IsNullOrEmpty(resultText)) resultText = winName + " won";
                }
                else
                {
                    if (runsA > runsB)
                    {
                        winnerTeamId = teamAId;
                        if (string.IsNullOrEmpty(resultText)) resultText = string.Format("{0} won by {1} runs", Str(teamA, "name", "Team A"), runsA - runsB);
                    }
                    else if (runsB > runsA)
                    {
                        winnerTeamId = teamBId;
                        if (string.IsNullOrEmpty(resultText)) resultText = string.Format("{0} won", Str(teamB, "name", "Team B"));
                    }
                    else
                    {
                        winnerTeamId = null;
                        if (string.IsNullOrEmpty(resultText)) resultText = "Match Tied";
                    }
                }

                Dictionary<string, object> sA = new Dictionary<string, object>();
                sA["battingTeamId"] = teamAId;
                sA["runs"] = runsA;
                sA["wickets"] = wicketsA;
                sA["legalBalls"] = ballsA;
                sA["allOut"] = allOutA;

                Dictionary<string, object> sB = new Dictionary<string, object>();
                sB["battingTeamId"] = teamBId;
                sB["runs"] = runsB;
                sB["wickets"] = wicketsB;
                sB["legalBalls"] = ballsB;
                sB["allOut"] = allOutB;

                Dictionary<string, object> entry = new Dictionary<string, object>();
                entry["id"] = "match-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                entry["teamAId"] = teamAId;
                entry["teamBId"] = teamBId;
                entry["oversLimit"] = oversLimit;
                entry["resultText"] = resultText;
                entry["winnerTeamId"] = winnerTeamId;
                entry["completedAt"] = DateTime.UtcNow.ToString("o");
                entry["inningsSummary"] = new ArrayList { sA, sB };

                ListOf(_state["completedMatches"]).Insert(0, entry);
                SaveState();
                Broadcast("points_updated");
                SendJson(res, 201, GetPublicState());
            }
            return;
        }

        Match mDelPts = Regex.Match(path, "^/api/points/match/([^/]+)$");
        if (mDelPts.Success && method == "DELETE")
        {
            string matchId = Uri.UnescapeDataString(mDelPts.Groups[1].Value);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                ArrayList kept = new ArrayList();
                foreach (object o in ListOf(_state["completedMatches"]))
                {
                    Dictionary<string, object> cm = Dict(o);
                    if (cm != null && Str(cm, "id", "") != matchId) kept.Add(cm);
                }
                _state["completedMatches"] = kept;
                SaveState();
                Broadcast("points_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        if (method == "PUT" && path == "/api/points/adjustment")
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            lock (_lock)
            {
                if (RequireAuthorizedDevice(req, res) == null) return;
                string teamId = Str(body, "teamId", "");
                if (FindTeam(teamId) == null)
                {
                    SendJson(res, 404, ErrorBody("TEAM_NOT_FOUND", "Team not found."));
                    return;
                }
                Dictionary<string, object> adjs = Dict(_state["pointsAdjustments"]);
                if (adjs == null) adjs = new Dictionary<string, object>();
                if (BoolVal(body, "reset", false))
                {
                    adjs.Remove(teamId);
                }
                else
                {
                    Dictionary<string, object> adj = new Dictionary<string, object>();
                    adj["played"] = IntVal(body, "played", 0);
                    adj["won"] = IntVal(body, "won", 0);
                    adj["lost"] = IntVal(body, "lost", 0);
                    adj["tied"] = IntVal(body, "tied", 0);
                    adj["bonusPoints"] = IntVal(body, "bonusPoints", 0);
                    double nrrOff = 0;
                    try { if (body.ContainsKey("nrrOffset") && body["nrrOffset"] != null) nrrOff = Convert.ToDouble(body["nrrOffset"]); } catch { }
                    adj["nrrOffset"] = nrrOff;
                    adjs[teamId] = adj;
                }
                _state["pointsAdjustments"] = adjs;
                SaveState();
                Broadcast("points_updated");
                SendJson(res, 200, GetPublicState());
            }
            return;
        }

        SendJson(res, 404, ErrorBody("API_NOT_FOUND", "Endpoint not found."));
    }

    private string GetMimeType(string ext)
    {
        switch (ext.ToLowerInvariant())
        {
            case ".html": return "text/html; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".js": return "application/javascript; charset=utf-8";
            case ".json": return "application/json; charset=utf-8";
            case ".svg": return "image/svg+xml";
            case ".png": return "image/png";
            case ".jpg":
            case ".jpeg": return "image/jpeg";
            case ".webp": return "image/webp";
            case ".ico": return "image/x-icon";
            default: return "application/octet-stream";
        }
    }

    private void ServeStatic(HttpListenerContext ctx)
    {
        HttpListenerRequest req = ctx.Request;
        HttpListenerResponse res = ctx.Response;
        string rel = req.Url.AbsolutePath;
        if (rel == "/" || string.IsNullOrEmpty(rel)) rel = "/index.html";
        else if (rel == "/admin") rel = "/admin.html";
        else if (rel == "/audience") rel = "/audience.html";

        rel = rel.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(_publicDir, rel));
        if (!full.StartsWith(_publicDir, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            byte[] nf = Encoding.UTF8.GetBytes("Not Found");
            res.StatusCode = 404;
            res.ContentType = "text/plain; charset=utf-8";
            res.ContentLength64 = nf.Length;
            res.OutputStream.Write(nf, 0, nf.Length);
            res.OutputStream.Close();
            return;
        }
        byte[] data = File.ReadAllBytes(full);
        string ext = Path.GetExtension(full);
        res.StatusCode = 200;
        res.ContentType = GetMimeType(ext);
        string lowerExt = ext.ToLowerInvariant();
        res.Headers["Cache-Control"] = (lowerExt == ".html" || lowerExt == ".js" || lowerExt == ".css") ? "no-store" : "public, max-age=300";
        res.ContentLength64 = data.Length;
        res.OutputStream.Write(data, 0, data.Length);
        res.OutputStream.Close();
    }

    public void Start()
    {
        HttpListener listener = new HttpListener();
        bool lanBound = false;
        try
        {
            listener.Prefixes.Add(string.Format("http://+:{0}/", _port));
            listener.Start();
            lanBound = true;
        }
        catch
        {
            listener = new HttpListener();
            listener.Prefixes.Add(string.Format("http://localhost:{0}/", _port));
            listener.Prefixes.Add(string.Format("http://127.0.0.1:{0}/", _port));
            listener.Start();
        }

        Console.WriteLine("\n==============================================================");
        Console.WriteLine("  KOSHTI SALVI PREMIER LEAGUE — SEASON 3 LIVE SCOREBOARD");
        Console.WriteLine("==============================================================");
        Console.WriteLine("  Portal:   http://localhost:{0}/", _port);
        Console.WriteLine("  Admin:    http://localhost:{0}/admin   (Max 2 live devices)", _port);
        Console.WriteLine("  Audience: http://localhost:{0}/audience", _port);
        if (lanBound)
        {
            foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                foreach (UnicastIPAddressInformation ip in ni.GetIPProperties().UnicastAddresses)
                {
                    if (ip.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ip.Address))
                    {
                        Console.WriteLine("  LAN:      http://{0}:{1}/", ip.Address, _port);
                    }
                }
            }
        }
        Console.WriteLine("==============================================================\n");

        while (true)
        {
            HttpListenerContext ctx = listener.GetContext();
            ThreadPool.QueueUserWorkItem(delegate(object stateObj)
            {
                HttpListenerContext c = (HttpListenerContext)stateObj;
                try
                {
                    if (c.Request.Url.AbsolutePath.StartsWith("/api/")) HandleApi(c);
                    else ServeStatic(c);
                }
                catch (Exception ex)
                {
                    try { SendJson(c.Response, 500, ErrorBody("INTERNAL_ERROR", ex.Message)); }
                    catch { }
                }
            }, ctx);
        }
    }
}
'@

Add-Type -TypeDefinition $csSource -ReferencedAssemblies System.Web.Extensions
$server = New-Object KsplServer($PSScriptRoot, $Port)
$server.Start()
