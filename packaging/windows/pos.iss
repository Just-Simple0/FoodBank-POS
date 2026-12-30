; FoodBank POS .exe 설치 파일(설계 6장). tools/release/installer.mjs가 /DAppVersion, /DStageDir을 넘겨 만든다.
;
; 처음 설치: 파일을 깐 뒤 마법사 화면(wizard.iss)이 이어서 PC 준비, Tailscale 로그인, 처음 설정, 서비스 등록까지 한다.
;            화면은 숨긴 도우미(pos installer <단계>)가 쓰는 상태 파일을 읽어 바뀐다. 백업 암호는 마지막 화면에만 보인다.
;            설정 전에 그만두면 파일만 깔린 채 끝나고, 설치 파일을 다시 실행하면(pos.env가 없으므로) 처음 설치로 이어진다.
; 업데이트:  pos update가 /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /UPDATER=1로 조용히 실행한다. 파일만 바꾼다.
; 다시 설치: 지운 뒤(데이터는 남음) 다시 깔거나, 마무리 도중 꺼져 서비스가 없으면 파일을 깔고 서비스만 다시 등록한다(pos installer repair).
; 지우기:    서비스 등록을 지우고 프로그램 파일과 우리가 만든 바탕화면 바로가기만 지운다. 데이터·설정·백업(%ProgramData%\FoodBankPOS)은 남긴다.
; 시험 설치: /TESTINSTALL=1을 붙여 처음 설치하면 --test-install로 설정한다(개발자 확인용, 시험용 합성 데이터를 넣을 수 있다).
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
; 처음 설정과 서비스 등록을 한 번에 하나만 하려고 두는 빈 파일
Type: files; Name: "{app}\setup.lock"

[Code]
const
  EnvKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';
  VCKey = 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  VCMinMinor = {#VCMinMinor};

type
  TMode = (modeFresh, modeReinstall, modeUpdate);

var
  Mode: TMode;

{ Sub이 S의 몇 번째 글자에서 시작하는지. 없으면 0. Inno의 Pos는 쓰지 않는다: 넘기는 글의 형에 따라 Windows의 코드 페이지로
  바꿔 세므로, 한글 Windows에서는 한글을 두 칸으로 센 자리가 나올 수 있다(그 자리에서 자르면 엉뚱한 글자가 지워진다). }
function Find(Sub, S: String): Integer;
var
  I: Integer;
begin
  Result := 0;
  for I := 1 to Length(S) - Length(Sub) + 1 do
    if (S[I] = Sub[1]) and (Copy(S, I, Length(Sub)) = Sub) then
    begin
      Result := I;
      exit;
    end;
end;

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
var
  Probe: String;
begin
  Result := True;
  { pos update가 앱을 멈추기 전에, 이 파일이 이 PC에서 켜지는지만 본다(스마트 앱 컨트롤이나 백신이 막는지). 표시만 남기고 끝낸다. }
  Probe := ExpandConstant('{param:PROBE|}');
  if Probe <> '' then
  begin
    SaveStringToFile(Probe, 'ok', False);
    Result := False;
    exit;
  end;
  if IsUpdater then
    Mode := modeUpdate
  else if not FileExists(DataDir + '\pos.env') then
    Mode := modeFresh
  else if FileExists(ExpandConstant('{autopf}\FoodBankPOS\install-layout.json')) then
  begin
    { 설정까지 하고 서비스를 등록하기 전에 꺼졌거나 등록만 지운 PC. 업데이트로는 고칠 수 없으니 이어서 등록한다. }
    if not RegKeyExists(HKLM, 'SYSTEM\CurrentControlSet\Services\FoodBankPOS') then
    begin
      Mode := modeReinstall;
      exit;
    end;
    SuppressibleMsgBox('FoodBank POS가 이미 설치돼 있어요.' + #13#10#13#10 +
      '업데이트는 책임자 화면(관리 → 알림)의 프로그램 버전에서 하거나,' + #13#10 + '관리자 권한 PowerShell에서 pos update로 하세요.',
      mbInformation, MB_OK, IDOK);
    Result := False;
  end
  else if DirExists(ExpandConstant('{commonappdata}\scoop\apps\pos')) then
  begin
    SuppressibleMsgBox('이 PC에는 예전 방식(Scoop)으로 설치한 FoodBank POS가 있어요.' + #13#10 + 'Scoop 설치는 더 이상 쓰지 않아요.' + #13#10#13#10 +
      'docs/install.md의 "예전 설정에서 옮기기"를 따라 Scoop 설치를 정리한 뒤' + #13#10 + '이 설치 파일을 다시 실행하세요.', mbInformation, MB_OK, IDOK);
    Result := False;
  end
  else
    Mode := modeReinstall;
end;

#include "wizard.iss"

{ 조용히 실행하면 화면을 만들지 않는다. Inno는 조용히 실행해도 페이지마다 아래 함수들을 불러 넘기므로, 거기서도 바로 돌아간다
  (빈 입력을 확인해 창을 띄우면 아무도 닫지 못해 멈춘다). }
function HasPages: Boolean;
begin
  Result := (Mode <> modeUpdate) and not WizardSilent;
end;

procedure InitializeWizard;
begin
  if HasPages then
    CreateWizardPages;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := HasPages and SkipWizardPage(PageID);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if HasPages then
    Result := LeaveWizardPage(CurPageID);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if HasPages then
    EnterWizardPage(CurPageID);
end;

procedure DeinitializeSetup;
begin
  StopTimer;
end;

function PathHas(Paths, Dir: String): Boolean;
begin
  Result := Find(';' + Uppercase(Dir) + ';', ';' + Uppercase(Paths) + ';') > 0;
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
  P := Find(';' + Uppercase(Dir) + ';', Uppercase(Padded));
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
  { 앱 서비스 없이 PostgreSQL만 등록돼 돌고 있을 수 있다. 쥐고 있는 파일을 바꿀 수 있게 멈춘다(없거나 멈춰 있으면 그대로). }
  if Mode = modeReinstall then
    Exec(ExpandConstant('{sys}\net.exe'), 'stop FoodBankPOS-PostgreSQL', '', SW_HIDE, ewWaitUntilTerminated, Code);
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

{ 이 설치 파일을 설치 폴더에 남긴다. 다음 업데이트가 실패하면 이것으로 이 버전에 되돌린다. 남기지 못하면 업데이트할 때 받는다. }
procedure KeepSetup;
var
  Dir, Name, Kept: String;
begin
  Dir := ExpandConstant('{app}\updates');
  Name := 'FoodBankPOS-Setup-{#AppVersion}.exe';
  Kept := Dir + '\' + Name;
  try
    ForceDirectories(Dir);
    if CompareText(ExpandConstant('{srcexe}'), Kept) <> 0 then
    begin
      DeleteFile(Kept + '.sha256');
      if not CopyFile(ExpandConstant('{srcexe}'), Kept, False) then
      begin
        Log('설치 파일을 남기지 못했어요.');
        exit;
      end;
    end;
    SaveStringToFile(Kept + '.sha256', GetSHA256OfFile(Kept) + '  ' + Name + #10, False);
  except
    Log('설치 파일을 남기지 못했어요: ' + GetExceptionMessage);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    AddToPath(ExpandConstant('{app}\app'));
    KeepSetup;
  end
  else if (CurStep = ssDone) and HasPages then
    OpenAppAtEnd;
end;

{ 우리가 만든 바탕화면 바로가기만 지운다(desktop-link.ts의 표시). 이름만 같은 다른 파일은 둔다. }
procedure DeleteAppLink;
var
  Link: String;
  Text: TArrayOfString;
  I: Integer;
begin
  Link := ExpandConstant('{commondesktop}\FoodBank POS.url');
  if not LoadStringsFromFile(Link, Text) then
    exit;
  for I := 0 to GetArrayLength(Text) - 1 do
    if Trim(Text[I]) = '[FoodBankPOS]' then
    begin
      DeleteFile(Link);
      exit;
    end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveFromPath(ExpandConstant('{app}\app'));
    DeleteAppLink;
    if not UninstallSilent then
      MsgBox('프로그램을 지웠어요.' + #13#10 + '데이터·설정·백업은 ' + ExpandConstant('{commonappdata}\FoodBankPOS') + '에 그대로 있어요.', mbInformation, MB_OK);
  end;
end;
