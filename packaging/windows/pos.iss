; FoodBank POS .exe 설치 파일(설계 6장). tools/release/installer.mjs가 /DAppVersion, /DStageDir을 넘겨 만든다.
;
; 처음 설치: 파일을 깔고, 마법사에서 받은 첫 책임자·백업 폴더로 pos setup --service를 보이는 창에서 돌린다
;            (백업 암호는 그 창에만 보이고 어디에도 저장하지 않는다).
; 업데이트:  pos update가 /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /UPDATER=1로 조용히 실행한다. 파일만 바꾼다.
; 다시 설치: 지운 뒤(데이터는 남음) 다시 깔면 파일을 깔고 서비스만 다시 등록한다.
; 지우기:    서비스 등록을 지우고 프로그램 파일만 지운다. 데이터·설정·백업(%ProgramData%\FoodBankPOS)은 남긴다.
; 시험 설치: /TESTINSTALL=1을 붙여 처음 설치하면 pos setup --test-install로 설정한다(개발자 확인용, 시험용 합성 데이터를 넣을 수 있다).
; 조용히 실행(/VERYSILENT)하면 파일만 깐다(처음 설정은 관리자 권한 PowerShell에서 pos setup). 마법사 입력 확인도 건너뛴다.
; Visual C++ 런타임: PostgreSQL 실행 파일에 필요하다(14.<VCMinMinor> 이상, installer.mjs가 PostgreSQL 파일의 빌드 도구 버전으로 정함).
;   파일을 바꾸기 전(PrepareToInstall) 없거나 오래됐으면 함께 넣은 vc_redist.x64.exe를 조용히 깐다(업데이트 때도).
;   깔지 못하면 파일을 바꾸지 않고 멈춘다(종료 코드 7, 다시 시작이 필요하면 8). 조용히 실행해도 같다.
;   /VCTEST=old|fail|restart 는 CI 시험용: old는 런타임이 오래된 것처럼, fail·restart는 설치가 실패·다시 시작 필요로 끝난 것처럼 다룬다.

#ifndef AppVersion
  #error AppVersion이 없어요. tools/release/installer.mjs로 만드세요.
#endif
#ifndef StageDir
  #error StageDir이 없어요. tools/release/installer.mjs로 만드세요.
#endif
#ifndef VCMinMinor
  #error VCMinMinor가 없어요. tools/release/installer.mjs로 만드세요.
#endif
#define KoreanIsl AddBackslash(CompilerPath) + "Languages\Korean.isl"

[Setup]
AppId={{8A124BEA-1837-40E8-A114-67D95BEDAD57}
AppName=FoodBank POS
AppVersion={#AppVersion}
AppVerName=FoodBank POS {#AppVersion}
AppPublisher=FoodBank POS
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\FoodBankPOS
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputBaseFilename=FoodBankPOS-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; 업데이트는 pos update가 서비스를 먼저 멈춘 뒤 실행한다. 다른 프로그램을 닫거나 다시 켜지 않는다.
CloseApplications=no
RestartApplications=no
ChangesEnvironment=yes
SetupLogging=yes
UninstallDisplayName=FoodBank POS
; 앱 아이콘(16~256px). 바탕화면 바로가기도 {app}에 깐 이 파일을 쓴다.
SetupIconFile=foodbank-pos.ico
UninstallDisplayIcon={app}\foodbank-pos.ico

[Languages]
#if FileExists(KoreanIsl)
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"
#else
Name: "en"; MessagesFile: "compiler:Default.isl"
#endif

[InstallDelete]
; 지난 버전의 파일이 남지 않게 프로그램 폴더를 비우고 새로 깐다. 데이터는 %ProgramData%에 있어 그대로다.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\pgsql"
Type: filesandordirs; Name: "{app}\winsw"
Type: filesandordirs; Name: "{app}\licenses"

[Files]
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\pgsql\*"; DestDir: "{app}\pgsql"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\winsw\*"; DestDir: "{app}\winsw"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\licenses\*"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "{#StageDir}\THIRD-PARTY.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "foodbank-pos.ico"; DestDir: "{app}"; Flags: ignoreversion
; 설치 폴더에 깔지 않고, 필요할 때만 임시 폴더에 풀어 실행한다.
Source: "{#StageDir}\vcredist\vc_redist.x64.exe"; Flags: dontcopy
; pos가 이 파일로 .exe 설치인지 안다. 맨 마지막에 깐다.
Source: "{#StageDir}\install-layout.json"; DestDir: "{app}"; Flags: ignoreversion

[UninstallRun]
Filename: "{app}\node\node.exe"; Parameters: """{app}\app\server\dist\cli.js"" service uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "FoodBankPOSServiceUninstall"; StatusMsg: "서비스 등록을 지우는 중…"

[UninstallDelete]
; pos update가 받아 둔 설치 파일과 Node 사본
Type: filesandordirs; Name: "{app}\updates"

[Code]
const
  EnvKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';
  VCKey = 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  VCMinMinor = {#VCMinMinor};

type
  TMode = (modeFresh, modeReinstall, modeUpdate);

var
  Mode: TMode;
  ManagerPage: TInputQueryWizardPage;
  BackupPage: TInputDirWizardPage;

function IsUpdater: Boolean;
begin
  Result := ExpandConstant('{param:UPDATER|0}') = '1';
end;

function IsTestInstall: Boolean;
begin
  Result := ExpandConstant('{param:TESTINSTALL|0}') = '1';
end;

function DataDir: String;
begin
  Result := ExpandConstant('{commonappdata}\FoodBankPOS');
end;

function InitializeSetup: Boolean;
begin
  Result := True;
  if IsUpdater then
    Mode := modeUpdate
  else if not FileExists(DataDir + '\pos.env') then
    Mode := modeFresh
  else if FileExists(ExpandConstant('{autopf}\FoodBankPOS\install-layout.json')) then
  begin
    SuppressibleMsgBox('FoodBank POS가 이미 설치돼 있어요.' + #13#10#13#10 +
      '업데이트는 책임자 화면(관리 → 알림)의 프로그램 버전에서 하거나, 관리자 권한 PowerShell에서 pos update로 하세요.',
      mbInformation, MB_OK, IDOK);
    Result := False;
  end
  else if DirExists(ExpandConstant('{commonappdata}\scoop\apps\pos')) then
  begin
    SuppressibleMsgBox('이 PC에는 예전 방식(Scoop)으로 설치한 FoodBank POS가 있어요. Scoop 설치는 더 이상 쓰지 않아요.' + #13#10#13#10 +
      'docs/install.md의 "예전 설정에서 옮기기"를 따라 Scoop 설치를 정리한 뒤 이 설치 파일을 다시 실행하세요.', mbInformation, MB_OK, IDOK);
    Result := False;
  end
  else
    Mode := modeReinstall;
end;

procedure InitializeWizard;
begin
  if Mode <> modeFresh then
    exit;
  if IsTestInstall then
    WizardForm.Caption := WizardForm.Caption + ' (시험 설치)';
  ManagerPage := CreateInputQueryPage(wpSelectTasks, '첫 책임자', '이 앱을 처음 관리할 사람',
    '그 사람이 Tailscale에 로그인하는 계정을 적으세요. 이 계정으로 접속하면 관리 화면을 쓸 수 있어요. 다른 직원은 나중에 관리 화면에서 승인해요.');
  ManagerPage.Add('Tailscale 로그인 계정(예: manager@example.com):', False);
  ManagerPage.Add('이름(비워도 돼요):', False);
  BackupPage := CreateInputDirPage(ManagerPage.ID, '매일 밤 백업', '백업 파일을 둘 폴더',
    '매일 밤 DB를 암호를 건 백업 파일로 남겨요. 메인 PC가 고장 나도 남도록 외장 디스크를 권해요. 나중에 바꿀 수 있어요.',
    False, '');
  BackupPage.Add('');
  BackupPage.Values[0] := DataDir + '\backups';
end;

function ValidLogin(S: String): Boolean;
var
  At, I: Integer;
begin
  At := Pos('@', S);
  Result := (At > 1) and (At < Length(S)) and (Pos('@', Copy(S, At + 1, Length(S))) = 0);
  for I := 1 to Length(S) do
    if (S[I] = ' ') or (S[I] = '"') or (S[I] = #9) then
      Result := False;
end;

function AbsoluteDir(S: String): Boolean;
begin
  Result := ((Length(S) >= 3) and (S[2] = ':') and (S[3] = '\')) or (Copy(S, 1, 2) = '\\');
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Dir: String;
begin
  Result := True;
  { 조용히 실행하면 Inno가 페이지마다 이 함수를 불러 넘긴다. 빈 입력을 확인해 창을 띄우면 아무도 닫지 못해 멈춘다. }
  if (Mode <> modeFresh) or WizardSilent then
    exit;
  if CurPageID = ManagerPage.ID then
  begin
    ManagerPage.Values[0] := Trim(ManagerPage.Values[0]);
    ManagerPage.Values[1] := Trim(ManagerPage.Values[1]);
    if not ValidLogin(ManagerPage.Values[0]) then
    begin
      SuppressibleMsgBox('Tailscale 로그인 계정을 이름@도메인 모양으로 적으세요(예: manager@example.com).', mbError, MB_OK, IDOK);
      Result := False;
    end
    else if Pos('"', ManagerPage.Values[1]) > 0 then
    begin
      SuppressibleMsgBox('이름에 큰따옴표(")는 쓸 수 없어요.', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end
  else if CurPageID = BackupPage.ID then
  begin
    Dir := Trim(BackupPage.Values[0]);
    if (Pos('"', Dir) > 0) or not AbsoluteDir(Dir) then
    begin
      SuppressibleMsgBox('백업 폴더를 D:\FoodBankPOS-backup처럼 드라이브부터 적으세요.', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

{ 명령줄 인수 하나. 끝의 \는 닫는 따옴표를 먹지 않게 두 번 쓴다. }
function Quote(S: String): String;
begin
  if (Length(S) > 0) and (S[Length(S)] = '\') then
    S := S + '\';
  Result := '"' + S + '"';
end;

function PathHas(Paths, Dir: String): Boolean;
begin
  Result := Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(Paths) + ';') > 0;
end;

procedure AddToPath(Dir: String);
var
  Paths: String;
begin
  if not RegQueryStringValue(HKLM, EnvKey, 'Path', Paths) then
    Paths := '';
  if PathHas(Paths, Dir) then
    exit;
  if (Paths <> '') and (Paths[Length(Paths)] <> ';') then
    Paths := Paths + ';';
  RegWriteExpandStringValue(HKLM, EnvKey, 'Path', Paths + Dir);
end;

procedure RemoveFromPath(Dir: String);
var
  Paths, Padded: String;
  P: Integer;
begin
  if not RegQueryStringValue(HKLM, EnvKey, 'Path', Paths) then
    exit;
  Padded := ';' + Paths + ';';
  P := Pos(';' + Uppercase(Dir) + ';', Uppercase(Padded));
  if P = 0 then
    exit;
  Delete(Padded, P, Length(Dir) + 1);
  RegWriteExpandStringValue(HKLM, EnvKey, 'Path', Copy(Padded, 2, Length(Padded) - 2));
end;

{ Visual C++ 2015-2022 x64 런타임이 깔려 있고 14.VCMinMinor 이상인지. Microsoft가 안내하는 레지스트리 값(두 보기 모두 본다). }
function VCRuntimeIn(RootKey: Integer): Boolean;
var
  Installed, Major, Minor: Cardinal;
begin
  Result := False;
  if not RegQueryDWordValue(RootKey, VCKey, 'Installed', Installed) or (Installed <> 1) then
    exit;
  if not RegQueryDWordValue(RootKey, VCKey, 'Major', Major) or not RegQueryDWordValue(RootKey, VCKey, 'Minor', Minor) then
    exit;
  Result := (Major > 14) or ((Major = 14) and (Minor >= VCMinMinor));
end;

function VCRuntimeOk: Boolean;
begin
  Result := VCRuntimeIn(HKLM64) or VCRuntimeIn(HKLM32);
end;

{ 파일을 바꾸기 전에 런타임을 확보한다. 못 하면 문구를 돌려주어 설치를 멈춘다(조용히 실행하면 종료 코드 7, 다시 시작 필요는 8).
  vc_redist 종료 코드: 0 성공, 1638 같거나 새 버전이 이미 있음, 3010·1641 다시 시작하면 마무리. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Test: String;
begin
  Result := '';
  Test := Lowercase(ExpandConstant('{param:VCTEST|}'));
  if (Test = '') and VCRuntimeOk then
  begin
    Log('Visual C++ 런타임: 14.' + IntToStr(VCMinMinor) + ' 이상이 있어요.');
    exit;
  end;
  Log('Visual C++ 런타임: 없거나 14.' + IntToStr(VCMinMinor) + '보다 오래돼 함께 넣은 것을 깝니다.');
  if not WizardSilent then
    WizardForm.PreparingLabel.Caption := 'Visual C++ 런타임을 까는 중…';
  ExtractTemporaryFile('vc_redist.x64.exe');
  if Test = 'fail' then
    Code := 1603
  else if Test = 'restart' then
    Code := 3010
  else if not Exec(ExpandConstant('{tmp}\vc_redist.x64.exe'), '/install /quiet /norestart', '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Log('Visual C++ 런타임: 설치 파일을 실행하지 못했어요.');
  Log(Format('Visual C++ 런타임 설치 종료 코드(vc_redist exit): %d', [Code]));
  if (Code = 3010) or (Code = 1641) then
  begin
    NeedsRestart := True;
    Result := 'Visual C++ 런타임을 깔았지만 Windows를 다시 시작해야 마무리돼요. 다시 시작한 뒤 이 설치 파일을 다시 실행하세요. 프로그램 파일은 바꾸지 않았어요.';
    exit;
  end;
  if ((Code = 0) or (Code = 1638)) and VCRuntimeOk then
  begin
    Log('Visual C++ 런타임: 준비됐어요.');
    exit;
  end;
  Result := Format('Visual C++ 런타임(14.%d 이상)을 깔지 못했어요(코드 %d). 이것이 없으면 DB(PostgreSQL)가 켜지지 않아요. ' +
    'https://aka.ms/vs/17/release/vc_redist.x64.exe 를 받아 깐 뒤 이 설치 파일을 다시 실행하세요. 프로그램 파일은 바꾸지 않았어요.', [VCMinMinor, Code]);
end;

procedure RunFirstSetup;
var
  Node, Cli, Params, Again: String;
  Code: Integer;
begin
  Node := ExpandConstant('{app}\node\node.exe');
  Cli := ExpandConstant('{app}\app\server\dist\cli.js');
  Params := Quote(Cli) + ' setup --manager ' + Quote(ManagerPage.Values[0]) + ' --name ' + Quote(ManagerPage.Values[1]) +
    ' --backup-dir ' + Quote(Trim(BackupPage.Values[0])) + ' --service --pause';
  Again := 'pos setup --service';
  { 시험 설치는 다시 할 때도 표시를 붙여야 시험용 합성 데이터를 넣을 수 있다. }
  if IsTestInstall then
  begin
    Params := Params + ' --test-install';
    Again := Again + ' --test-install';
  end;
  WizardForm.StatusLabel.Caption := '처음 설정 중… 새로 열린 창의 안내를 따르세요.';
  if not Exec(Node, Params, DataDir + '\..', SW_SHOWNORMAL, ewWaitUntilTerminated, Code) then
    Code := -1;
  { 3(EXIT_SERVICE_PENDING): 설정은 끝났고 서비스 등록만 남았다(pos setup은 설정 파일이 있으면 거절한다).
    그 밖의 실패는 설정 파일을 쓴 뒤 DB 준비에서 멈췄을 수도 있으니 창에 나온 안내를 먼저 따르게 한다. }
  if Code = 3 then
    MsgBox('프로그램을 깔고 처음 설정도 마쳤지만 서비스 등록을 마치지 못했어요.' + #13#10#13#10 +
      '창에 나온 문제를 고친 뒤 관리자 권한 PowerShell에서 서비스 등록만 다시 하세요:' + #13#10 +
      'pos service install', mbError, MB_OK)
  else if Code <> 0 then
    MsgBox('프로그램은 깔았지만 처음 설정을 마치지 못했어요.' + #13#10#13#10 +
      '창에 나온 안내대로 고친 뒤(폴더를 치우라고 했다면 먼저 치운 뒤) 관리자 권한 PowerShell에서 다시 하세요:' + #13#10 +
      Again, mbError, MB_OK);
end;

procedure RunServiceReinstall;
var
  Cmd, Node, Cli, Line: String;
  Code: Integer;
begin
  Node := Quote(ExpandConstant('{app}\node\node.exe'));
  Cli := Quote(ExpandConstant('{app}\app\server\dist\cli.js'));
  Cmd := ExpandConstant('{cmd}');
  { 서비스를 다시 등록한다. 앱이 안 켜지면(DB 구조가 이전 버전) 구조를 맞추고 한 번 더.
    창은 결과를 읽을 수 있게 멈춘 뒤, 성공이면 0, 둘 다 실패면 1로 끝난다(pause의 종료 코드가 결과를 덮지 않게). }
  Line := '/c "(' + Node + ' ' + Cli + ' service install || (' + Node + ' ' + Cli + ' migrate && ' + Node + ' ' + Cli +
    ' service install)) && (echo. & pause & exit 0) || (echo. & pause & exit 1)"';
  WizardForm.StatusLabel.Caption := '서비스를 다시 등록하는 중… 새로 열린 창의 안내를 따르세요.';
  if not Exec(Cmd, Line, DataDir + '\..', SW_SHOWNORMAL, ewWaitUntilTerminated, Code) or (Code <> 0) then
    MsgBox('서비스를 다시 등록하지 못했어요. 관리자 권한 PowerShell에서 pos service install로 하세요.', mbError, MB_OK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then
    exit;
  AddToPath(ExpandConstant('{app}\app'));
  if WizardSilent then
    exit;
  if Mode = modeFresh then
    RunFirstSetup
  else if Mode = modeReinstall then
    RunServiceReinstall;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveFromPath(ExpandConstant('{app}\app'));
    if not UninstallSilent then
      MsgBox('프로그램을 지웠어요. 데이터·설정·백업은 ' + ExpandConstant('{commonappdata}\FoodBankPOS') + '에 그대로 있어요.', mbInformation, MB_OK);
  end;
end;
