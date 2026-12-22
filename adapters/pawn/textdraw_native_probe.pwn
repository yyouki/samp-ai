/*
 * SAMP.AI standalone native TextDraw probe.
 *
 * Load this as a separate filterscript on a disposable/test server.
 * It creates three global and three player TextDraws for one RCON admin only.
 * It never changes the production adapter or shows global draws to all players.
 */

#include <a_samp>

#define TDP_ALIGNMENT_COUNT (3)
#define TDP_AUTO_STOP_MS (90000)

#if defined SAMP_AI_PROBE_TARGET_SAMP_COMPAT
    #define TDP_BUILD_TARGET "samp-compat"
#else
    #define TDP_BUILD_TARGET "open.mp"
#endif

new Text:g_TDProbeGlobal[TDP_ALIGNMENT_COUNT];
new PlayerText:g_TDProbePlayer[MAX_PLAYERS][TDP_ALIGNMENT_COUNT];

new g_TDProbeOwner = INVALID_PLAYER_ID;
new g_TDProbeAutoStopTimer = -1;

forward TDP_AutoStop();

/* Reset all handles to their tagged invalid values before first use. */
stock TDP_ResetHandles()
{
    for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
    {
        g_TDProbeGlobal[index] = Text:INVALID_TEXT_DRAW;
    }

    for (new playerid = 0; playerid < MAX_PLAYERS; playerid++)
    {
        for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
        {
            g_TDProbePlayer[playerid][index] = PlayerText:INVALID_TEXT_DRAW;
        }
    }
    return 1;
}

/* Each case deliberately uses explicit native arguments; no editor-rect conversion occurs. */
stock Text:TDP_CreateGlobalDraw(index)
{
    new label[48];
    switch (index)
    {
        case 0:
        {
            format(label, sizeof(label), "GLOBAL LEFT A1");
            return TextDrawCreate(55.0, 75.0, label);
        }
        case 1:
        {
            format(label, sizeof(label), "GLOBAL CENTER A2");
            return TextDrawCreate(320.0, 155.0, label);
        }
        case 2:
        {
            format(label, sizeof(label), "GLOBAL RIGHT A3");
            return TextDrawCreate(585.0, 235.0, label);
        }
    }
    return Text:INVALID_TEXT_DRAW;
}

stock PlayerText:TDP_CreatePlayerDraw(playerid, index)
{
    new label[48];
    switch (index)
    {
        case 0:
        {
            format(label, sizeof(label), "PLAYER LEFT A1");
            return CreatePlayerTextDraw(playerid, 55.0, 310.0, label);
        }
        case 1:
        {
            format(label, sizeof(label), "PLAYER CENTER A2");
            return CreatePlayerTextDraw(playerid, 320.0, 365.0, label);
        }
        case 2:
        {
            format(label, sizeof(label), "PLAYER RIGHT A3");
            return CreatePlayerTextDraw(playerid, 585.0, 420.0, label);
        }
    }
    return PlayerText:INVALID_TEXT_DRAW;
}

/* Alignment is set before TextSize so the runtime receives the intended call order. */
stock TDP_ConfigureGlobalDraw(Text:textdraw, index)
{
    TextDrawFont(textdraw, 1);
    TextDrawLetterSize(textdraw, 0.22, 1.10);
    TextDrawColor(textdraw, 0xFFFFFFFF);
    TextDrawBackgroundColor(textdraw, 0x000000FF);
    TextDrawBoxColor(textdraw, 0x203040C0);
    TextDrawUseBox(textdraw, 1);
    TextDrawSetOutline(textdraw, 1);
    TextDrawSetShadow(textdraw, 0);
    TextDrawSetProportional(textdraw, 1);

    switch (index)
    {
        case 0:
        {
            TextDrawAlignment(textdraw, TEXT_DRAW_ALIGN_LEFT);
            TextDrawTextSize(textdraw, 250.0, 145.0);
        }
        case 1:
        {
            TextDrawAlignment(textdraw, TEXT_DRAW_ALIGN_CENTER);
            TextDrawTextSize(textdraw, 95.0, 40.0);
        }
        case 2:
        {
            TextDrawAlignment(textdraw, TEXT_DRAW_ALIGN_RIGHT);
            TextDrawTextSize(textdraw, 350.0, 315.0);
        }
    }
    return 1;
}

stock TDP_ConfigurePlayerDraw(playerid, PlayerText:textdraw, index)
{
    PlayerTextDrawFont(playerid, textdraw, 1);
    PlayerTextDrawLetterSize(playerid, textdraw, 0.22, 1.10);
    PlayerTextDrawColor(playerid, textdraw, 0xFFFFFFFF);
    PlayerTextDrawBackgroundColor(playerid, textdraw, 0x000000FF);
    PlayerTextDrawBoxColor(playerid, textdraw, 0x304020C0);
    PlayerTextDrawUseBox(playerid, textdraw, 1);
    PlayerTextDrawSetOutline(playerid, textdraw, 1);
    PlayerTextDrawSetShadow(playerid, textdraw, 0);
    PlayerTextDrawSetProportional(playerid, textdraw, 1);

    switch (index)
    {
        case 0:
        {
            PlayerTextDrawAlignment(playerid, textdraw, TEXT_DRAW_ALIGN_LEFT);
            PlayerTextDrawTextSize(playerid, textdraw, 250.0, 145.0);
        }
        case 1:
        {
            PlayerTextDrawAlignment(playerid, textdraw, TEXT_DRAW_ALIGN_CENTER);
            PlayerTextDrawTextSize(playerid, textdraw, 95.0, 40.0);
        }
        case 2:
        {
            PlayerTextDrawAlignment(playerid, textdraw, TEXT_DRAW_ALIGN_RIGHT);
            PlayerTextDrawTextSize(playerid, textdraw, 350.0, 315.0);
        }
    }
    return 1;
}

/* Global handles are always destroyed; player handles are destroyed while their owner is connected. */
stock TDP_Cleanup()
{
    if (g_TDProbeAutoStopTimer != -1)
    {
        KillTimer(g_TDProbeAutoStopTimer);
        g_TDProbeAutoStopTimer = -1;
    }

    for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
    {
        if (g_TDProbeGlobal[index] != Text:INVALID_TEXT_DRAW)
        {
            if (g_TDProbeOwner != INVALID_PLAYER_ID && IsPlayerConnected(g_TDProbeOwner))
            {
                TextDrawHideForPlayer(g_TDProbeOwner, g_TDProbeGlobal[index]);
            }
            TextDrawDestroy(g_TDProbeGlobal[index]);
            g_TDProbeGlobal[index] = Text:INVALID_TEXT_DRAW;
        }

        if (
            g_TDProbeOwner != INVALID_PLAYER_ID &&
            IsPlayerConnected(g_TDProbeOwner) &&
            g_TDProbePlayer[g_TDProbeOwner][index] != PlayerText:INVALID_TEXT_DRAW
        )
        {
            PlayerTextDrawHide(g_TDProbeOwner, g_TDProbePlayer[g_TDProbeOwner][index]);
            PlayerTextDrawDestroy(g_TDProbeOwner, g_TDProbePlayer[g_TDProbeOwner][index]);
            g_TDProbePlayer[g_TDProbeOwner][index] = PlayerText:INVALID_TEXT_DRAW;
        }
    }

    g_TDProbeOwner = INVALID_PLAYER_ID;
    return 1;
}

stock TDP_Start(playerid)
{
    if (!IsPlayerAdmin(playerid))
    {
        SendClientMessage(playerid, 0xE05A5AFF, "[TDProbe] Hanya RCON admin yang boleh menjalankan probe.");
        return 0;
    }

    if (g_TDProbeOwner != INVALID_PLAYER_ID)
    {
        SendClientMessage(playerid, 0xE0B050FF, "[TDProbe] Probe lain sedang berjalan. Gunakan /tdprobe_status.");
        return 0;
    }

    g_TDProbeOwner = playerid;
    for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
    {
        g_TDProbeGlobal[index] = Text:INVALID_TEXT_DRAW;
        g_TDProbePlayer[playerid][index] = PlayerText:INVALID_TEXT_DRAW;
    }

    new failures = 0;
    for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
    {
        g_TDProbeGlobal[index] = TDP_CreateGlobalDraw(index);
        if (g_TDProbeGlobal[index] == Text:INVALID_TEXT_DRAW)
        {
            failures++;
            printf("[SAMP.AI.TDPROBE] event=create_failed target=%s scope=global owner=%d alignment=%d",
                TDP_BUILD_TARGET, playerid, index + 1);
        }
        else
        {
            TDP_ConfigureGlobalDraw(g_TDProbeGlobal[index], index);
            printf("[SAMP.AI.TDPROBE] event=created target=%s scope=global owner=%d alignment=%d handle=%d",
                TDP_BUILD_TARGET, playerid, index + 1, _:g_TDProbeGlobal[index]);
        }

        g_TDProbePlayer[playerid][index] = TDP_CreatePlayerDraw(playerid, index);
        if (g_TDProbePlayer[playerid][index] == PlayerText:INVALID_TEXT_DRAW)
        {
            failures++;
            printf("[SAMP.AI.TDPROBE] event=create_failed target=%s scope=player owner=%d alignment=%d",
                TDP_BUILD_TARGET, playerid, index + 1);
        }
        else
        {
            TDP_ConfigurePlayerDraw(playerid, g_TDProbePlayer[playerid][index], index);
            printf("[SAMP.AI.TDPROBE] event=created target=%s scope=player owner=%d alignment=%d handle=%d",
                TDP_BUILD_TARGET, playerid, index + 1, _:g_TDProbePlayer[playerid][index]);
        }
    }

    if (failures > 0)
    {
        TDP_Cleanup();
        SendClientMessage(playerid, 0xE05A5AFF, "[TDProbe] Pembuatan native gagal. Semua handle yang berhasil dibuat sudah dibersihkan.");
        printf("[SAMP.AI.TDPROBE] event=aborted target=%s owner=%d create_failures=%d",
            TDP_BUILD_TARGET, playerid, failures);
        return 0;
    }

    for (new index = 0; index < TDP_ALIGNMENT_COUNT; index++)
    {
        /* Global TextDraws are shown only to the invoking admin, never to all players. */
        TextDrawShowForPlayer(playerid, g_TDProbeGlobal[index]);
        PlayerTextDrawShow(playerid, g_TDProbePlayer[playerid][index]);

        printf("[SAMP.AI.TDPROBE] event=show_requested target=%s owner=%d alignment=%d global_handle=%d player_handle=%d",
            TDP_BUILD_TARGET,
            playerid,
            index + 1,
            _:g_TDProbeGlobal[index],
            _:g_TDProbePlayer[playerid][index]
        );
    }

    g_TDProbeAutoStopTimer = SetTimer("TDP_AutoStop", TDP_AUTO_STOP_MS, false);
    SendClientMessage(playerid, 0x60D090FF, "[TDProbe] 3 global + 3 player TextDraw dibuat dan show diminta hanya untuk Anda.");
    SendClientMessage(playerid, 0x60D090FF, "[TDProbe] Periksa hasil visual, lalu jalankan /tdprobe_stop. Cleanup otomatis dalam 90 detik.");
    printf("[SAMP.AI.TDPROBE] event=started target=%s owner=%d global_count=3 player_count=3 timeout_ms=%d",
        TDP_BUILD_TARGET, playerid, TDP_AUTO_STOP_MS);
    return 1;
}

stock TDP_Stop(playerid)
{
    if (g_TDProbeOwner == INVALID_PLAYER_ID)
    {
        SendClientMessage(playerid, 0xE0B050FF, "[TDProbe] Tidak ada probe yang aktif.");
        return 0;
    }

    if (g_TDProbeOwner != playerid && !IsPlayerAdmin(playerid))
    {
        SendClientMessage(playerid, 0xE05A5AFF, "[TDProbe] Hanya pemilik probe atau RCON admin yang boleh menghentikannya.");
        return 0;
    }

    new owner = g_TDProbeOwner;
    TDP_Cleanup();
    if (IsPlayerConnected(owner))
    {
        SendClientMessage(owner, 0x60D090FF, "[TDProbe] Semua TextDraw probe sudah dibersihkan.");
    }
    printf("[SAMP.AI.TDPROBE] event=stopped target=%s owner=%d stopped_by=%d",
        TDP_BUILD_TARGET, owner, playerid);
    return 1;
}

public TDP_AutoStop()
{
    g_TDProbeAutoStopTimer = -1;
    if (g_TDProbeOwner == INVALID_PLAYER_ID) return 1;

    new owner = g_TDProbeOwner;
    TDP_Cleanup();
    if (IsPlayerConnected(owner))
    {
        SendClientMessage(owner, 0x60D090FF, "[TDProbe] Waktu habis; semua TextDraw probe dibersihkan otomatis.");
    }
    printf("[SAMP.AI.TDPROBE] event=auto_stopped target=%s owner=%d", TDP_BUILD_TARGET, owner);
    return 1;
}

public OnFilterScriptInit()
{
    TDP_ResetHandles();
    g_TDProbeOwner = INVALID_PLAYER_ID;
    g_TDProbeAutoStopTimer = -1;
    print("[SAMP.AI] TextDraw native probe loaded. RCON command: /tdprobe");
    return 1;
}

public OnFilterScriptExit()
{
    TDP_Cleanup();
    print("[SAMP.AI] TextDraw native probe unloaded; tracked global TextDraws were cleaned up.");
    return 1;
}

public OnPlayerDisconnect(playerid, reason)
{
    #pragma unused reason
    if (g_TDProbeOwner == playerid)
    {
        /* PlayerTextDraws are also destroyed automatically on disconnect by the runtime. */
        TDP_Cleanup();
        printf("[SAMP.AI.TDPROBE] event=owner_disconnected target=%s owner=%d", TDP_BUILD_TARGET, playerid);
    }
    return 1;
}

public OnPlayerCommandText(playerid, cmdtext[])
{
    if (strcmp(cmdtext, "/tdprobe", true) == 0)
    {
        TDP_Start(playerid);
        return 1;
    }

    if (strcmp(cmdtext, "/tdprobe_stop", true) == 0)
    {
        TDP_Stop(playerid);
        return 1;
    }

    if (strcmp(cmdtext, "/tdprobe_status", true) == 0)
    {
        if (!IsPlayerAdmin(playerid))
        {
            SendClientMessage(playerid, 0xE05A5AFF, "[TDProbe] Hanya RCON admin yang boleh melihat status.");
            return 1;
        }
        if (g_TDProbeOwner == INVALID_PLAYER_ID)
        {
            SendClientMessage(playerid, 0xE0B050FF, "[TDProbe] Status: idle.");
        }
        else
        {
            new message[96];
            format(message, sizeof(message), "[TDProbe] Status: aktif; pemilik player ID %d.", g_TDProbeOwner);
            SendClientMessage(playerid, 0x60D090FF, message);
        }
        return 1;
    }
    return 0;
}
