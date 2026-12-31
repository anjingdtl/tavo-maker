(function () {
    const actionMap = {
        toggleNav: () => document.getElementById('sidebar')?.classList.toggle('mobile-open'),
        switchTab: (target) => window.switchTab?.(target.dataset.tab),
        openAIGenerate: (target) => window.openAIGenerate?.(target.dataset.mode),
        newCard: () => window.newCard?.(),
        importCard: () => window.importCard?.(),
        importTxt: () => window.importTxt?.(),
        exportJSON: () => window.exportJSON?.(),
        exportPNG: () => window.exportPNG?.(),
        togglePreview: () => window.togglePreview?.(),
        openAISettings: () => window.openAISettings?.(),
        addFirstMes: () => window.addFirstMes?.(),
        addGroupGreeting: () => window.addGroupGreeting?.(),
        switchExampleMode: (target) => window.switchExampleMode?.(target.dataset.mode),
        addDialogueBlock: () => window.addDialogueBlock?.(),
        focusTags: () => document.getElementById('tagInput')?.focus(),
        toggleCollapse: (target) => window.toggleCollapse?.(target),
        addLorebookEntry: () => window.addLorebookEntry?.(),
        importLorebook: () => window.importLorebook?.(),
        exportLorebook: () => window.exportLorebook?.(),
        addRegexEntry: () => window.addRegexEntry?.(),
        addSource: () => window.addSource?.(),
        stLB_import: () => window.stLB_import?.(),
        stLB_export: () => window.stLB_export?.(),
        stLB_new: () => window.stLB_new?.(),
        stLB_addEntry: () => window.stLB_addEntry?.(),
        stLB_aiOptimizeAll: () => window.stLB_aiOptimizeAll?.(),
        stRX_import: () => window.stRX_import?.(),
        stRX_export: () => window.stRX_export?.(),
        stRX_new: () => window.stRX_new?.(),
        stRX_addEntry: () => window.stRX_addEntry?.(),
        copyJSON: () => window.copyJSON?.(),
        switchPreview: (target) => window.switchPreview?.(target.dataset.preview, target),
        closeAISettings: () => window.closeAISettings?.(),
        localQwenAction: () => window.localQwen?.action(),
        localQwenTrial: () => window.localQwen?.trial(),
        localQwenStop: () => window.localQwen?.stop(),
        saveAISettings: () => window.saveAISettings?.(),
        testAIConnection: () => window.testAIConnection?.(),
        detectModelContextWindow: () => window.detectModelContextWindow?.(),
        closeAIGenerate: () => window.closeAIGenerate?.(),
        aiGenerateAll: () => window.aiGenerateAll?.(),
        grokDetectCli: () => window.grokDetectCli?.(),
        grokLoginBrowser: () => window.grokLoginBrowser?.(),
        grokLoginDevice: () => window.grokLoginDevice?.(),
        grokCancelLogin: () => window.grokCancelLogin?.(),
        grokLogout: () => window.grokLogout?.(),
        grokTestConnection: () => window.grokTestConnection?.(),
        grokShowDiagnostics: () => window.grokShowDiagnostics?.(),
        copyGrokInstallWin: () => window.copyGrokInstallCmd?.('windows'),
        copyGrokInstallUnix: () => window.copyGrokInstallCmd?.('unix'),
        copyGrokInstallNpm: () => window.copyGrokInstallCmd?.('npm'),
        // Novelist actions
        nv_beginChapter: () => window.nv_beginChapter?.(),
        nv_chapterMemory: () => window.nv_chapterMemory?.(),
        nv_newProject: () => window.nv_newProject?.(),
        nv_saveProject: () => window.nv_saveProject?.(),
        nv_loadProject: () => window.nv_loadProject?.(),
        nv_exportMd: () => window.nv_exportMd?.(),
        nv_exportTxt: () => window.nv_exportTxt?.(),
        nv_switchMode: (target) => window.nv_switchMode?.(target.dataset.mode),
        nv_switchResTab: (target) => window.nv_switchResTab?.(target.dataset.restab),
        nv_toggleSidebar: () => window.nv_toggleSidebar?.(),
        nv_toggleEditorPanel: () => window.nv_toggleEditorPanel?.(),
        nv_addChapter: () => window.nv_addChapter?.(),
        nv_continue: () => window.nv_continue?.(),
        nv_polish: () => window.nv_polish?.(),
        nv_rewrite: () => window.nv_rewrite?.(),
        nv_freeformContinue: () => window.nv_freeformContinue?.(),
        nv_freeformAddUser: () => window.nv_freeformAddUser?.(),
        nv_openContextConfig: () => window.nv_openContextConfig?.(),
        nv_closeContextConfig: () => window.nv_closeContextConfig?.(),
        nv_saveContextConfig: () => window.nv_saveContextConfig?.(),
        nv_setQuickPreset: (target) => window.nv_setQuickPreset?.(target.dataset.preset),
        nv_restoreAutoContext: () => window.nv_restoreAutoContext?.(),
        nv_addCharacter: () => window.nv_addCharacter?.(),
        nv_addWorldBook: () => window.nv_addWorldBook?.(),
        nv_addNote: () => window.nv_addNote?.(),
        nv_importNotes: () => window.nv_importNotes?.(),
        nv_setNoteMode: (target) => window.nv_setNoteMode?.(target.dataset.mode),
        nv_openNotePicker: () => window.nv_openNotePicker?.(),
        nv_closeNotePicker: () => window.nv_closeNotePicker?.(),
        nv_toggleNoteSelection: (target) => window.nv_toggleNoteSelection?.(target.dataset.id),
        nv_selectAllNotes: () => window.nv_selectAllNotes?.(),
        nv_resetNoteSelection: () => window.nv_resetNoteSelection?.(),
        nv_setStyleWeight: (target) => window.nv_setStyleWeight?.(target.dataset.key, target.dataset.weight),
        nv_reanalyzeNoteStyles: () => window.nv_reanalyzeNoteStyles?.(),
        nv_openStyleProfile: () => window.nv_openStyleProfile?.(),
        nv_closeStyleProfile: () => window.nv_closeStyleProfile?.(),
        nv_setRetrievalTopK: (target) => window.nv_setRetrievalTopK?.(target.dataset.value || target.value),
        nv_setRetrievalFragmentChars: (target) => window.nv_setRetrievalFragmentChars?.(target.dataset.value || target.value),
        nv_addPreset: () => window.nv_addPreset?.(),
        nv_deleteResource: (target) => window.nv_deleteResource?.(target.dataset.type, target.dataset.id),
        nv_toggleResource: (target) => window.nv_toggleResource?.(target.dataset.type, target.dataset.id),
        nv_toggleCollection: (target) => window.nv_toggleCollection?.(target.dataset.id),
        nv_openUsage: () => window.nv_openUsage?.(),
        nv_openPipelineTasks: () => window.nv_openPipelineTasks?.(),
        nv_openContextPreview: () => window.nv_openContextPreview?.(),
        nv_closeInsight: (target) => window.nv_closeInsight?.(target.dataset.modal),
        nv_selectChapter: (target) => window.nv_selectChapter?.(target.dataset.id),
        nv_deleteChapter: (target) => window.nv_deleteChapter?.(target.dataset.id),
        nv_generateSummary: (target, evt) => { evt?.stopPropagation(); window.nv_generateSummary?.(target.dataset.id); },
        nv_toggleSummary: (target, evt) => { evt?.stopPropagation(); window.nv_toggleSummary?.(target.dataset.id); },
        nv_batchGenSummaries: () => window.nv_batchGenSummaries?.(),
        nv_deleteLongMemory: (target) => window.nv_deleteLongMemory?.(parseInt(target.dataset.idx)),
        nv_generateAllLongMemories: () => window.nv_generateAllLongMemories?.(),
        nv_markFinal: () => window.nv_markFinal?.(),
        nv_clearChapter: () => window.nv_clearChapter?.(),
        nv_pipeline: () => window.nv_pipeline?.(),
        nv_freeformPipeline: () => window.nv_freeformPipeline?.(),
        nv_pipelineAccept: () => window.nv_pipelineAccept?.(),
        nv_pipelineReject: () => window.nv_pipelineReject?.(),
        nv_cancelPipeline: () => window.nv_cancelPipeline?.(),
        nv_typoTheme: (target) => window.nv_changeTypography?.('theme', target.dataset.theme),
        nv_typoBg: (target) => window.nv_changeTypography?.('backgroundColor', target.dataset.bg),
        nv_confirmPrompt: () => window.nv_confirmPrompt?.(),
        nv_cancelPrompt: () => window.nv_cancelPrompt?.(),
        // Novelist · Continuity Center
        nv_openContinuity: () => window.nv_openContinuity?.(),
        nv_refreshContinuity: () => window.nv_refreshContinuity?.(),
        nv_runCheckpoint: () => window.nv_runCheckpoint?.(),
        nv_runCanonExtract: () => window.nv_runCanonExtract?.(),
        nv_buildStyleProfileV2: () => window.nv_buildStyleProfileV2?.(),
        nv_runOutboxNow: () => window.nv_runOutboxNow?.(),
        nv_batchPrepare: () => window.nv_batchPrepare?.(),
        nv_batchStart: () => window.nv_batchStart?.(),
        nv_batchStop: () => window.nv_batchStop?.(),
        nv_clearBatch: () => window.nv_clearBatch?.(),
    };

    function bindStaticActions() {
        document.addEventListener('click', (event) => {
            const target = event.target.closest('[data-action]');
            if (!target) return;
            const handler = actionMap[target.dataset.action];
            if (!handler) return;
            event.preventDefault();
            handler(target, event);
        });

        // Enter key confirms nvPromptModal
        document.getElementById('nvPromptInput')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); window.nv_confirmPrompt?.(); }
            if (e.key === 'Escape') { e.preventDefault(); window.nv_cancelPrompt?.(); }
        });

        document.getElementById('fileInput')?.addEventListener('change', (event) => {
            window.handleFileImport?.(event);
        });
        document.getElementById('txtFileInput')?.addEventListener('change', (event) => {
            window.handleTxtImport?.(event);
        });
        document.getElementById('stLBFileInput')?.addEventListener('change', (event) => {
            window.stLB_handleImport?.(event);
        });
        document.getElementById('stRXFileInput')?.addEventListener('change', (event) => {
            window.stRX_handleImport?.(event);
        });

        document.getElementById('nvCharFileInput')?.addEventListener('change', (event) => {
            window.nv_handleCharImport?.(event);
        });
        document.getElementById('nvWBFileInput')?.addEventListener('change', (event) => {
            window.nv_handleWBImport?.(event);
        });
        document.getElementById('nvNoteFileInput')?.addEventListener('change', (event) => {
            window.nv_handleNoteImport?.(event);
        });
        document.getElementById('nvProjectFileInput')?.addEventListener('change', (event) => {
            window.nv_handleProjectLoad?.(event);
        });

        document.getElementById('llmProvider')?.addEventListener('change', () => {
            window.updateProviderPanels?.();
        });
        document.getElementById('llmContextWindowMode')?.addEventListener('change', () => {
            window.updateContextWindowModeUI?.();
        });

        document.addEventListener('change', event => {
            const target = event.target.closest('[data-nv-note-setting]');
            if (!target) return;
            if (target.dataset.nvNoteSetting === 'retrievalTopK') window.nv_setRetrievalTopK?.(target.value);
            if (target.dataset.nvNoteSetting === 'retrievalFragmentChars') window.nv_setRetrievalFragmentChars?.(target.value);
        });

        document.querySelectorAll('[data-st-lb-field]').forEach((input) => {
            input.addEventListener('input', () => {
                const field = input.dataset.stLbField;
                window.stLB_state[field] = input.type === 'number' ? Number(input.value) : input.value;
                if(field==='token_budget') window.stLB_updateTokenDisplay?.();
            });
            input.addEventListener('change', () => {
                if (input.type === 'checkbox') {
                    window.stLB_state[input.dataset.stLbField] = input.checked;
                }
            });
        });
    }

    window.TavoUI = {
        bindStaticActions,
    };

    document.addEventListener('tavo-desktop-ready', bindStaticActions, { once: true });
})();
