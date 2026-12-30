{ 설치 마법사의 화면(설계 6장). pos.iss의 [Code] 안에 끼워 넣는다.

  검은 창을 띄우지 않는다. 숨긴 도우미(pos installer <단계>)를 기다리지 않고 띄우고, 타이머로 상태 파일을 읽어 화면을 바꾼다.
  상태 파일은 마법사의 임시 폴더(관리자만 씀)에 있고 한 줄에 키=값이다. 비밀값은 그 파일로 오가지 않는다.
    PIN: 환경 변수 POS_SETUP_PIN으로 finish에만 건네고 바로 지운다(명령줄, 기록, 파일에 남지 않게).
    백업 암호: 설정 파일(pos.env)에서 직접 읽어 화면에만 보인다.

  설치 전: 첫 책임자 → 매일 밤 백업 → 설치
  설치 뒤: 이 PC 준비(ready) → Tailscale 로그인(signin) → 관리 콘솔에서 켤 것(console) → 마무리(finish) → 자동 백업 암호 → 끝
  Tailscale은 다른 PC에서 쓸 때만 필요하다. 건너뛰거나 실패해도 설치는 끝나고, 메인 PC에서는 바로 쓸 수 있다.
  다시 설치(데이터가 남아 있음): 마무리 화면에서 repair만 돌린다. 업데이트와 조용한 실행은 화면을 만들지 않는다. }

const
  DnsPageUrl = 'https://login.tailscale.com/admin/dns';
  MachinesPageUrl = 'https://login.tailscale.com/admin/machines';
  LoginSite = 'https://login.tailscale.com/';
  TickMs = 500;
  { 도우미는 적어도 1초에 한 번 seq를 늘린다. 20초 그대로면 죽은 것으로 본다. 시계가 아니라 본 횟수로 세어, PC가 잠들었다 깨도 속지 않는다. }
  StuckTicks = 40;
  { 처음 상태가 나오기까지는 더 기다린다(방금 깐 node.exe를 백신이 살펴보는 동안). }
  FirstTicks = 180;
  SysClose = $F060;
  MenuGrayed = 1;

type
  TJob = (jobNone, jobLook, jobReady, jobSignin, jobConsole, jobFinish, jobRepair);

var
  { 글의 폭을 재는 칸. 보이지 않는다. }
  Ruler: TNewStaticText;
  ManagerPage: TInputQueryWizardPage;
  BackupPage: TInputDirWizardPage;
  PrepPage, LoginPage, ConsolePage, WorkPage, PasswordPage: TWizardPage;

  { 이 PC 준비 }
  SleepCheck, TailscaleCheck, PublicCheck: TNewCheckBox;
  PrepStatus: TNewStaticText;
  PrepBar: TNewProgressBar;
  PrepSkip: TNewButton;
  { Tailscale 로그인 }
  LoginButton, LoginAgain, LoginLater: TNewButton;
  LoginStatus: TNewStaticText;
  { 관리 콘솔에서 켤 것 }
  DnsMark, ExpiryMark, ExpiryHow, FunnelTitle, FunnelMark, FunnelHow, ConsoleStatus: TNewStaticText;
  FunnelButton, ConsoleAgain: TNewButton;
  { 마무리 }
  WorkStatus: TNewStaticText;
  WorkBar: TNewProgressBar;
  WorkMemo: TNewMemo;
  WorkRetry: TNewButton;
  { 자동 백업 암호 }
  PasswordEdit: TNewEdit;
  PasswordCheck: TNewCheckBox;
  { 끝 }
  LeftMemo: TNewMemo;
  OpenCheck: TNewCheckBox;

  { 도우미 }
  CurJob: TJob;
  JobNo, SilentTicks, Hold: Integer;
  TimerId: Longword;
  StatusFile, CancelFile, LastSeq: String;
  Lines: TArrayOfString;
  { 마지막으로 안 사실들 }
  FactSleep, FactTailscale, FactSignedIn, FactLogin, FactHost, FactDns, FactHttps, FactFunnel, FactExpiry: String;
  { 로그인 화면에서 보일 까닭(설치 실패, 로그인 실패) }
  LoginNote: String;
  Pin: String;
  Moving, Quitting, LoginSkipped, PasswordReady, WorkOk, OpenReady: Boolean;
  ResultUrl, ResultPublic, ResultPublicUrl, ResultLeft, ResultAgain: String;

function SetTimer(hWnd, nIDEvent, uElapse, lpTimerFunc: Longword): Longword;
external 'SetTimer@user32.dll stdcall';
function KillTimer(hWnd, nIDEvent: Longword): Boolean;
external 'KillTimer@user32.dll stdcall';
function GetSystemMenu(hWnd: HWND; bRevert: Boolean): HWND;
external 'GetSystemMenu@user32.dll stdcall';
function EnableMenuItem(hMenu: HWND; uIDEnableItem, uEnable: Longword): Integer;
external 'EnableMenuItem@user32.dll stdcall';
function SetEnvVar(lpName, lpValue: String): Boolean;
external 'SetEnvironmentVariableW@kernel32.dll stdcall';
{ 값에 0(NULL)을 주면 변수를 지운다. }
function ClearEnvVar(lpName: String; lpValue: Longword): Boolean;
external 'SetEnvironmentVariableW@kernel32.dll stdcall';

{ ── 작은 도구 ── }

{ 명령줄 인수 하나. 끝의 \는 닫는 따옴표를 먹지 않게 두 번 쓴다. }
function Quote(S: String): String;
begin
  if (Length(S) > 0) and (S[Length(S)] = '\') then
    S := S + '\';
  Result := '"' + S + '"';
end;

{ ── 줄 나누기 ──
  Windows는 한글을 글자마다 끊을 수 있다고 보아 단어 중간에서 줄을 바꾼다. 그래서 넘치기 전에 우리가 줄을 나눈다. }

function TextWidth(S: String; Font: TFont): Integer;
begin
  if Ruler = nil then
  begin
    Ruler := TNewStaticText.Create(WizardForm);
    Ruler.Visible := False;
    Ruler.Parent := WizardForm;
    Ruler.ShowAccelChar := False;
    Ruler.WordWrap := False;
    Ruler.AutoSize := True;
  end;
  Ruler.Font.Assign(Font);
  Ruler.Caption := S;
  Result := Ruler.Width;
end;

{ 한 문장을 띄어쓰기에서만 나눈다. 띄어쓰기가 없는 긴 주소는 그대로 둔다. }
function FitWords(S: String; Font: TFont; Width: Integer): String;
var
  Line, Word: String;
  P: Integer;
begin
  Result := '';
  Line := '';
  while S <> '' do
  begin
    P := Find(' ', S);
    if P = 0 then
      P := Length(S) + 1;
    Word := Copy(S, 1, P - 1);
    Delete(S, 1, P);
    if Line = '' then
      Line := Word
    else if TextWidth(Line + ' ' + Word, Font) <= Width then
      Line := Line + ' ' + Word
    else
    begin
      Result := Result + Line + #13#10;
      Line := Word;
    end;
  end;
  Result := Result + Line;
end;

{ 한글이나 괄호로 끝나는 문장의 끝('요. ')이 있는 자리. 없으면 0. 버전이나 파일 이름의 점은 문장의 끝이 아니다. }
function SentenceEnd(S: String): Integer;
var
  I: Integer;
begin
  Result := 0;
  for I := 2 to Length(S) - 1 do
    if (S[I] = '.') and (S[I + 1] = ' ') and ((S[I - 1] = ')') or ((Ord(S[I - 1]) >= $AC00) and (Ord(S[I - 1]) <= $D7A3))) then
    begin
      Result := I;
      exit;
    end;
end;

{ 한 줄에 다 들어가면 그대로, 아니면 문장마다 줄을 나누고, 그래도 긴 문장은 띄어쓰기에서 나눈다. 이미 나눈 줄은 지킨다. }
function Fit(S: String; Font: TFont; Width: Integer): String;
var
  Line: String;
  P: Integer;
begin
  Result := '';
  { 글자 모양에 따라 재는 값이 조금 다를 수 있어 끝을 조금 남긴다. }
  Width := Width - ScaleX(4);
  repeat
    P := Find(#13#10, S);
    if P = 0 then
      P := Length(S) + 1;
    Line := Copy(S, 1, P - 1);
    Delete(S, 1, P + 1);
    if TextWidth(Line, Font) > Width then
      while SentenceEnd(Line) > 0 do
      begin
        P := SentenceEnd(Line);
        Result := Result + FitWords(Copy(Line, 1, P), Font, Width) + #13#10;
        Delete(Line, 1, P + 1);
      end;
    Result := Result + FitWords(Line, Font, Width);
    if S <> '' then
      Result := Result + #13#10;
  until S = '';
end;

{ 알림 창의 글. 창의 폭은 Windows가 정하므로 좁은 창에도 들어가는 폭으로 나눈다. }
function FitBox(S: String): String;
begin
  Result := Fit(S, WizardForm.Font, ScaleX(270));
end;

procedure Say(S: String; Kind: TMsgBoxType);
begin
  Hold := Hold + 1;
  try
    MsgBox(FitBox(S), Kind, MB_OK);
  finally
    Hold := Hold - 1;
  end;
end;

{ 물어보는 창. 기본은 '아니요'다. 창이 떠 있는 동안에는 타이머가 화면을 바꾸지 않는다. }
function Ask(S: String): Boolean;
begin
  Hold := Hold + 1;
  try
    Result := MsgBox(FitBox(S), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
  finally
    Hold := Hold - 1;
  end;
end;

{ 인터넷 창은 설치 파일을 실행한 사람의 권한으로 연다(관리자 권한 브라우저를 띄우지 않는다). }
procedure OpenPage(Url: String);
var
  Code: Integer;
  Opened: Boolean;
begin
  try
    Opened := ShellExecAsOriginalUser('open', Url, '', '', SW_SHOWNORMAL, ewNoWait, Code);
  except
    Opened := False;
  end;
  if not Opened then
    Say('인터넷 창을 열지 못했어요. 인터넷 주소 칸에 직접 넣으세요:' + #13#10#13#10 + Url, mbInformation);
end;

function StartsWith(Head, S: String): Boolean;
begin
  Result := Copy(S, 1, Length(Head)) = Head;
end;

{ 주소에 쓰이는 글자만 있는지. }
function PlainUrl(S: String): Boolean;
var
  I: Integer;
begin
  Result := S <> '';
  for I := 1 to Length(S) do
    if Find(S[I], 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:/._-?=&%') = 0 then
      Result := False;
end;

{ 메인 PC에서 여는 주소는 http://127.0.0.1:숫자/ 뿐이다. }
function LocalUrl(S: String): Boolean;
var
  I: Integer;
begin
  Result := StartsWith('http://127.0.0.1:', S) and (Length(S) > 18) and (S[Length(S)] = '/');
  for I := 18 to Length(S) - 1 do
    if (S[I] < '0') or (S[I] > '9') then
      Result := False;
end;

{ Tailscale이 준 주소만 연다. }
function LoginUrl(S: String): Boolean;
begin
  Result := StartsWith(LoginSite, S) and PlainUrl(S);
end;

procedure SetText(L: TNewStaticText; S: String);
begin
  S := Fit(S, L.Font, L.Width);
  if L.Caption <> S then
    L.Caption := S;
end;

{ ── 첫 책임자와 백업 폴더 ── }

function AbsoluteDir(S: String): Boolean;
begin
  Result := ((Length(S) >= 3) and (S[2] = ':') and (S[3] = '\')) or (Copy(S, 1, 2) = '\\');
end;

{ PIN으로 쓸 수 없는 까닭(괜찮으면 빈 글자). 앱의 규칙(server/src/pin.ts의 weakPinReason)과 같다. }
function PinProblem(S: String): String;
var
  I: Integer;
  Same, Up, Down: Boolean;
begin
  Result := '';
  if Length(S) <> 6 then
    Result := 'PIN은 숫자 6자리예요.'
  else
  begin
    Same := True;
    Up := True;
    Down := True;
    for I := 1 to 6 do
    begin
      if (S[I] < '0') or (S[I] > '9') then
        Result := 'PIN은 숫자 6자리예요.';
      if I > 1 then
      begin
        if S[I] <> S[1] then
          Same := False;
        if Ord(S[I]) <> Ord(S[I - 1]) + 1 then
          Up := False;
        if Ord(S[I]) + 1 <> Ord(S[I - 1]) then
          Down := False;
      end;
    end;
    if Result = '' then
      if Same then
        Result := '같은 숫자만 쓴 PIN은 쓸 수 없어요.'
      else if Up or Down then
        Result := '123456처럼 이어지는 숫자는 쓸 수 없어요.';
  end;
end;

function CheckManagerPage: Boolean;
var
  Problem: String;
begin
  Result := False;
  ManagerPage.Values[0] := Trim(ManagerPage.Values[0]);
  if ManagerPage.Values[0] = '' then
    Say('첫 책임자의 이름을 적으세요.', mbError)
  else if Find('"', ManagerPage.Values[0]) > 0 then
    Say('이름에 큰따옴표(")는 쓸 수 없어요.', mbError)
  else
  begin
    Problem := PinProblem(ManagerPage.Values[1]);
    if Problem <> '' then
      Say(Problem, mbError)
    else if ManagerPage.Values[1] <> ManagerPage.Values[2] then
      Say('두 번 적은 PIN이 서로 달라요. 다시 적으세요.', mbError)
    else
      Result := True;
  end;
end;

function CheckBackupPage: Boolean;
var
  Dir: String;
begin
  Dir := Trim(BackupPage.Values[0]);
  Result := AbsoluteDir(Dir);
  if not Result then
    Say('백업 폴더를 D:\FoodBankPOS-backup처럼 드라이브부터 적으세요.', mbError)
  { 설정 파일에 그대로 쓸 수 없는 글자(system.ts의 renderEnvFile). 파일을 다 깔고 나서 멈추지 않게 여기서 본다. 39번은 작은따옴표다. }
  else if (Find('"', Dir) > 0) or (Find('#', Dir) > 0) or (Find(#39, Dir) > 0) or (Find('`', Dir) > 0) then
  begin
    Result := False;
    Say('백업 폴더 이름에 따옴표나 # 글자는 쓸 수 없어요. 다른 폴더를 적으세요.', mbError);
  end;
end;

{ ── 도우미 ── }

{ 마지막으로 읽은 상태의 값. 없으면 빈 글자. }
function Status(Key: String): String;
var
  I: Integer;
begin
  Result := '';
  for I := 0 to GetArrayLength(Lines) - 1 do
    if StartsWith(Key + '=', Lines[I]) then
      Result := Copy(Lines[I], Length(Key) + 2, Length(Lines[I]));
end;

procedure Keep(var Fact: String; Key: String);
var
  V: String;
begin
  V := Status(Key);
  if V <> '' then
    Fact := V;
end;

{ 기다리던 도우미를 그만두게 한다. 도우미는 1초 안에 끝난다. finish와 repair는 시작했으면 끝까지 한다.
  다시 띄운 finish와 repair는 앞의 것이 정말 끝날 때까지 스스로 기다린다(setup-turn.ts). }
procedure CancelJob;
begin
  if CurJob = jobNone then
    exit;
  SaveStringToFile(CancelFile, 'cancel', False);
  CurJob := jobNone;
end;

function JobName(Job: TJob): String;
begin
  case Job of
    jobLook: Result := 'look';
    jobReady: Result := 'ready';
    jobSignin: Result := 'signin';
    jobConsole: Result := 'console';
    jobFinish: Result := 'finish';
    jobRepair: Result := 'repair';
  else
    Result := '';
  end;
end;

procedure JobEnded(Job: TJob; State, Error, Hint: String); forward;
procedure JobProgress; forward;

procedure StartJob(Job: TJob; Params: String);
var
  Code: Integer;
  Started: Boolean;
begin
  CancelJob;
  JobNo := JobNo + 1;
  StatusFile := ExpandConstant('{tmp}\status-') + IntToStr(JobNo) + '.txt';
  CancelFile := ExpandConstant('{tmp}\cancel-') + IntToStr(JobNo) + '.txt';
  SetArrayLength(Lines, 0);
  LastSeq := '';
  SilentTicks := 0;
  Log('설치 도우미 시작: ' + JobName(Job));
  Started := Exec(ExpandConstant('{app}\node\node.exe'),
    Quote(ExpandConstant('{app}\app\server\dist\cli.js')) + ' installer ' + JobName(Job) +
      ' --status ' + Quote(StatusFile) + ' --cancel ' + Quote(CancelFile) + Params,
    DataDir + '\..', SW_HIDE, ewNoWait, Code);
  if Started then
    CurJob := Job
  else
    JobEnded(Job, 'failed', '설치 도우미를 실행하지 못했어요(' + SysErrorMessage(Code) + ').', '');
end;

function PublicParam: String;
begin
  Result := '';
  if PublicCheck.Checked then
    Result := ' --public';
end;

{ PIN은 도우미를 띄우는 동안만 환경 변수에 둔다. 칸은 비우고, 다시 할 때를 위해 끝날 때까지 메모리에만 갖고 있는다. }
procedure StartFinish;
var
  Params: String;
begin
  if ManagerPage.Values[1] <> '' then
    Pin := ManagerPage.Values[1];
  ManagerPage.Values[1] := '';
  ManagerPage.Values[2] := '';
  Params := ' --name ' + Quote(ManagerPage.Values[0]) + ' --backup-dir ' + Quote(Trim(BackupPage.Values[0])) + PublicParam;
  if IsTestInstall then
    Params := Params + ' --test-install';
  SetEnvVar('POS_SETUP_PIN', Pin);
  try
    StartJob(jobFinish, Params);
  finally
    ClearEnvVar('POS_SETUP_PIN', 0);
  end;
end;

procedure Tick(Arg1, Arg2, Arg3, Arg4: Longword);
var
  Fresh: TArrayOfString;
  Job: TJob;
  State: String;
begin
  if (Hold > 0) or (CurJob = jobNone) then
    exit;
  Hold := Hold + 1;
  try
    if LoadStringsFromLockedFile(StatusFile, Fresh) and (GetArrayLength(Fresh) > 0) then
      Lines := Fresh;
    if Status('seq') <> LastSeq then
    begin
      LastSeq := Status('seq');
      SilentTicks := 0;
      Keep(FactSleep, 'sleep');
      Keep(FactTailscale, 'tailscale');
      Keep(FactSignedIn, 'signedIn');
      Keep(FactLogin, 'login');
      Keep(FactHost, 'host');
      Keep(FactDns, 'dns');
      Keep(FactHttps, 'https');
      Keep(FactFunnel, 'funnel');
      Keep(FactExpiry, 'expiry');
    end
    else
      SilentTicks := SilentTicks + 1;
    State := Status('state');
    Job := CurJob;
    if (State = 'done') or (State = 'failed') or (State = 'stopped') then
    begin
      CurJob := jobNone;
      Log('설치 도우미 끝: ' + JobName(Job) + ', ' + State + ' ' + Status('error'));
      JobEnded(Job, State, Status('error'), Status('hint'));
    end
    else if (SilentTicks >= FirstTicks) or ((LastSeq <> '') and (SilentTicks >= StuckTicks)) then
    begin
      { 멈춰 있기만 한 것일 수도 있으니 그만두라고 남겨 둔다. }
      CancelJob;
      Log('설치 도우미가 대답하지 않음: ' + JobName(Job));
      JobEnded(Job, 'dead', '설치 도우미가 대답하지 않아요. 하던 일: ' + Status('message'), '');
    end
    else
      JobProgress;
  except
    Log('화면을 새로 고치지 못함: ' + GetExceptionMessage);
  finally
    Hold := Hold - 1;
  end;
end;

procedure StartTimer;
begin
  if TimerId = 0 then
    TimerId := SetTimer(0, 0, TickMs, CreateCallback(@Tick));
end;

procedure StopTimer;
begin
  if TimerId <> 0 then
    KillTimer(0, TimerId);
  TimerId := 0;
end;

{ 다음 단추를 누른 것처럼 넘어간다. }
procedure GoNext;
begin
  Moving := True;
  try
    WizardForm.NextButton.Enabled := True;
    WizardForm.NextButton.OnClick(WizardForm.NextButton);
  finally
    Moving := False;
  end;
end;

{ ── 화면 만들기 ── }

function AddTextAt(Page: TWizardPage; Left, Top, Width: Integer; S: String): TNewStaticText;
begin
  Result := TNewStaticText.Create(Page);
  Result.Parent := Page.Surface;
  Result.AutoSize := False;
  Result.ShowAccelChar := False;
  Result.WordWrap := True;
  Result.Left := Left;
  Result.Top := Top;
  Result.Width := Width;
  Result.Caption := Fit(S, Result.Font, Width);
  Result.AdjustHeight;
end;

function AddText(Page: TWizardPage; Top: Integer; S: String): TNewStaticText;
begin
  Result := AddTextAt(Page, 0, Top, Page.SurfaceWidth, S);
end;

{ 글이 바뀌는 칸. 줄이 늘어도 잘리지 않게 높이를 넉넉히 정해 둔다. }
function AddStatus(Page: TWizardPage; Top, Width, Height: Integer): TNewStaticText;
begin
  Result := AddTextAt(Page, 0, Top, Width, '');
  Result.Height := Height;
end;

function Below(C: TControl; Gap: Integer): Integer;
begin
  Result := C.Top + C.Height + ScaleY(Gap);
end;

function AddButton(Page: TWizardPage; Left, Top, Width: Integer; S: String; Click: TNotifyEvent): TNewButton;
begin
  Result := TNewButton.Create(Page);
  Result.Parent := Page.Surface;
  Result.Left := Left;
  Result.Top := Top;
  Result.Width := Width;
  Result.Height := WizardForm.NextButton.Height;
  Result.Caption := S;
  Result.OnClick := Click;
end;

function AddCheck(Page: TWizardPage; Top: Integer; S: String): TNewCheckBox;
begin
  Result := TNewCheckBox.Create(Page);
  Result.Parent := Page.Surface;
  Result.Left := 0;
  Result.Top := Top;
  Result.Width := Page.SurfaceWidth;
  Result.Height := ScaleY(20);
  Result.Caption := S;
end;

function AddBar(Page: TWizardPage; Top: Integer): TNewProgressBar;
begin
  Result := TNewProgressBar.Create(Page);
  Result.Parent := Page.Surface;
  Result.Left := 0;
  Result.Top := Top;
  Result.Width := Page.SurfaceWidth;
  Result.Height := ScaleY(18);
  Result.Min := 0;
  Result.Max := 100;
  Result.Visible := False;
end;

function AddMemo(Owner: TComponent; Parent: TWinControl; Left, Top, Width, Height: Integer): TNewMemo;
begin
  Result := TNewMemo.Create(Owner);
  Result.Parent := Parent;
  Result.Left := Left;
  Result.Top := Top;
  Result.Width := Width;
  Result.Height := Height;
  Result.ReadOnly := True;
  Result.WordWrap := True;
  Result.ScrollBars := ssVertical;
  Result.Visible := False;
end;

procedure ShowBar(Bar: TNewProgressBar; Percent: Integer);
begin
  if Percent < 0 then
    Bar.Style := npbstMarquee
  else
  begin
    Bar.Style := npbstNormal;
    if Percent > 100 then
      Percent := 100;
    Bar.Position := Percent;
  end;
  Bar.Visible := True;
end;

{ ── 이 PC 준비 ── }

procedure RefreshPrep;
var
  Busy: Boolean;
begin
  Busy := (CurJob = jobLook) or (CurJob = jobReady);
  if FactSleep = 'off' then
  begin
    SleepCheck.Checked := True;
    SleepCheck.Caption := '전원에 꽂혀 있을 때 잠들지 않게 하기 (이미 됐어요)';
  end;
  if FactTailscale = 'yes' then
  begin
    TailscaleCheck.Checked := True;
    TailscaleCheck.Caption := 'Tailscale 설치하기 (이미 됐어요)';
  end;
  SleepCheck.Enabled := not Busy and (FactSleep <> 'off');
  TailscaleCheck.Enabled := not Busy and (FactTailscale <> 'yes');
  PublicCheck.Enabled := not Busy;
  WizardForm.NextButton.Enabled := not Busy;
  if not Busy then
    PrepBar.Visible := False;
end;

{ 고른 것 중 아직 안 된 것을 한다. 할 것이 없으면 True(바로 다음). }
function LeavePrep: Boolean;
var
  Params: String;
begin
  Params := '';
  if SleepCheck.Checked and (FactSleep <> 'off') then
    Params := Params + ' --sleep';
  if TailscaleCheck.Checked and (FactTailscale <> 'yes') then
    Params := Params + ' --tailscale';
  Result := Params = '';
  if Result then
    exit;
  PrepSkip.Visible := False;
  SetText(PrepStatus, '준비하는 중이에요. Tailscale 설치는 몇 분 걸려요.');
  ShowBar(PrepBar, -1);
  StartJob(jobReady, Params);
  RefreshPrep;
end;

procedure PrepSkipClick(Sender: TObject);
begin
  GoNext;
end;

procedure PrepEnded(Job: TJob; State, Error, Hint: String);
var
  Problems: String;
begin
  if Job = jobLook then
  begin
    { 지금 상태를 못 봐도 고른 것은 할 수 있다. }
    PublicCheck.Checked := Status('publicDefault') = 'on';
    SetText(PrepStatus, '');
    RefreshPrep;
    exit;
  end;
  RefreshPrep;
  if State <> 'done' then
  begin
    SetText(PrepStatus, Error + ' ' + Hint + #13#10 + '[다음]을 누르면 다시 해요.');
    PrepSkip.Visible := True;
    exit;
  end;
  SetText(PrepStatus, '');
  Problems := Status('sleepProblem');
  LoginNote := Status('tailscaleProblem');
  if Problems <> '' then
    Say(Problems + #13#10#13#10 + '이것은 나중에 해도 돼요. 설치는 이어서 할게요.', mbInformation);
  GoNext;
end;

function AddNote(Page: TWizardPage; Top: Integer; S: String): TNewStaticText;
begin
  Result := AddTextAt(Page, ScaleX(18), Top, Page.SurfaceWidth - ScaleX(18), S);
end;

procedure CreatePrepPage(AfterID: Integer);
var
  T: TNewStaticText;
begin
  PrepPage := CreateCustomPage(AfterID, '이 PC 준비', '프로그램은 다 깔았어요. 이제 이 PC를 준비해요.');
  T := AddText(PrepPage, 0, '할 것을 고르고 [다음]을 누르세요.');
  SleepCheck := AddCheck(PrepPage, Below(T, 10), '전원에 꽂혀 있을 때 잠들지 않게 하기');
  SleepCheck.Checked := True;
  T := AddNote(PrepPage, Below(SleepCheck, 0), '이 PC가 잠들면 다른 PC에서 못 써요. 화면만 꺼지는 것은 그대로예요.');
  TailscaleCheck := AddCheck(PrepPage, Below(T, 8), 'Tailscale 설치하기');
  TailscaleCheck.Checked := True;
  T := AddNote(PrepPage, Below(TailscaleCheck, 0), '다른 PC에서 쓸 앱 주소를 만드는 프로그램이에요. 이 PC에만 설치해요. 설치하면 이용 약관(tailscale.com/terms)에 동의하는 것으로 봐요.');
  PublicCheck := AddCheck(PrepPage, Below(T, 8), '다른 PC에서도 쓰기');
  T := AddNote(PrepPage, Below(PublicCheck, 0), '앱 주소를 인터넷에 열어요. 책임자가 등록한 PC만 들어올 수 있어요.');
  PrepBar := AddBar(PrepPage, Below(T, 12));
  PrepSkip := AddButton(PrepPage, PrepPage.SurfaceWidth - ScaleX(110), Below(PrepBar, 6), ScaleX(110), '건너뛰기', @PrepSkipClick);
  PrepSkip.Visible := False;
  PrepStatus := AddStatus(PrepPage, Below(PrepBar, 8), PrepSkip.Left - ScaleX(8), PrepPage.SurfaceHeight - Below(PrepBar, 8));
end;

{ ── Tailscale 로그인 ── }

function SignedIn: Boolean;
begin
  Result := (FactTailscale = 'yes') and (FactSignedIn = 'yes');
end;

procedure RefreshLogin;
var
  S: String;
  Busy: Boolean;
begin
  Busy := CurJob <> jobNone;
  LoginAgain.Visible := (CurJob = jobSignin) and LoginUrl(Status('authUrl'));
  LoginButton.Visible := True;
  LoginButton.Enabled := not Busy;
  LoginButton.Caption := '로그인 페이지 열기';
  LoginLater.Visible := True;
  LoginLater.Enabled := CurJob <> jobReady;
  WizardForm.NextButton.Enabled := False;
  S := LoginNote;
  if Busy then
  begin
    S := Status('message');
    if (CurJob = jobSignin) and (S = '') then
      S := '로그인 페이지를 여는 중이에요.';
  end
  else if SignedIn then
  begin
    S := '로그인됨: ' + FactLogin + #13#10 + '[다음]을 누르세요.';
    if LoginNote <> '' then
      S := S + #13#10 + LoginNote;
    LoginButton.Visible := False;
    LoginLater.Visible := False;
    WizardForm.NextButton.Enabled := True;
  end
  else if FactTailscale <> 'yes' then
  begin
    if S = '' then
      S := '이 PC에 Tailscale이 아직 없어요.';
    S := S + #13#10 + '설치하면 이용 약관(tailscale.com/terms)에 동의하는 것으로 봐요.';
    LoginButton.Caption := 'Tailscale 설치하기';
  end
  else if FactSignedIn = 'other' then
  begin
    if S = '' then
      S := '이 PC의 다른 Windows 계정이 Tailscale을 쓰고 있어요. 그 계정에서 로그아웃한 뒤 다시 하세요.';
    LoginButton.Caption := '다시 확인';
  end;
  SetText(LoginStatus, S);
end;

procedure LoginClick(Sender: TObject);
begin
  LoginNote := '';
  if FactTailscale <> 'yes' then
    StartJob(jobReady, ' --tailscale')
  else if FactSignedIn = 'other' then
    StartJob(jobLook, '')
  else
    StartJob(jobSignin, '');
  RefreshLogin;
end;

procedure LoginAgainClick(Sender: TObject);
begin
  if LoginUrl(Status('authUrl')) then
    OpenPage(Status('authUrl'));
end;

procedure LoginLaterClick(Sender: TObject);
begin
  if not Ask('지금 로그인하지 않으면 다른 PC는 아직 못 써요. 이 PC에서는 그대로 쓸 수 있어요. 나중에 관리자 권한 PowerShell에서 pos prepare로 이어서 할 수 있어요.' + #13#10#13#10 + '로그인을 건너뛸까요?') then
    exit;
  { 묻는 동안에는 타이머가 멈춰 있었다. 그사이 로그인이 끝났으면 건너뛰지 않는다. }
  Tick(0, 0, 0, 0);
  if SignedIn and (CurJob = jobNone) then
    exit;
  CancelJob;
  LoginSkipped := True;
  GoNext;
end;

procedure EnterLogin;
begin
  { 이미 로그인돼 있어도 한 번 돌린다(바로 끝나고, Run unattended를 켜 준다). }
  if SignedIn then
    StartJob(jobSignin, '');
  RefreshLogin;
end;

procedure LoginEnded(Job: TJob; State, Error, Hint: String);
begin
  LoginNote := '';
  if (State = 'failed') or (State = 'dead') then
  begin
    LoginNote := Trim(Error + ' ' + Hint);
    { 할 일이 까닭부터 다시 말하면 한 번만 보인다. }
    if StartsWith(Error, Hint) then
      LoginNote := Hint;
  end
  else if Job = jobReady then
    LoginNote := Status('tailscaleProblem')
  else if Job = jobSignin then
    LoginNote := Status('unattendedProblem');
  RefreshLogin;
end;

procedure CreateLoginPage(AfterID: Integer);
var
  T: TNewStaticText;
  W: Integer;
begin
  LoginPage := CreateCustomPage(AfterID, 'Tailscale 로그인', '다른 PC에서 쓸 앱 주소를 만들 준비예요.');
  T := AddText(LoginPage, 0, '사무실에서 함께 관리하는 계정으로 로그인하세요. 인터넷 창에서 로그인하고 [Connect]를 누르면 이 화면이 저절로 바뀌어요.');
  T := AddText(LoginPage, Below(T, 6), '이 계정은 앱 주소를 만드는 데만 써요. 직원의 이름이나 PIN과는 상관없어요.');
  W := ScaleX(140);
  LoginButton := AddButton(LoginPage, 0, Below(T, 14), W, '로그인 페이지 열기', @LoginClick);
  LoginAgain := AddButton(LoginPage, W + ScaleX(8), LoginButton.Top, W, '페이지 다시 열기', @LoginAgainClick);
  LoginLater := AddButton(LoginPage, LoginPage.SurfaceWidth - ScaleX(110), LoginButton.Top, ScaleX(110), '나중에 할게요', @LoginLaterClick);
  LoginStatus := AddStatus(LoginPage, Below(LoginButton, 14), LoginPage.SurfaceWidth, LoginPage.SurfaceHeight - Below(LoginButton, 14));
end;

{ ── 관리 콘솔에서 켤 것 ── }

procedure Mark(L: TNewStaticText; Done: Boolean);
begin
  if Done then
    SetText(L, '됨')
  else
    SetText(L, '남음');
end;

function ConsoleLeft: String;
begin
  Result := '';
  if FactDns <> 'on' then
    Result := Result + #13#10 + '- MagicDNS 켜기';
  if FactHttps <> 'on' then
    Result := Result + #13#10 + '- HTTPS 인증서 켜기';
  if FactExpiry <> 'off' then
    Result := Result + #13#10 + '- 로그인 만료 끄기';
  if PublicCheck.Checked and (FactFunnel <> 'on') then
    Result := Result + #13#10 + '- Funnel 허용하기';
end;

{ PC 이름이 길면 방법이 한 줄 늘어난다. 아래 것들을 그만큼 내린다. }
procedure PlaceConsole;
begin
  ExpiryHow.AdjustHeight;
  FunnelTitle.Top := Below(ExpiryHow, 14);
  FunnelMark.Top := FunnelTitle.Top;
  FunnelButton.Top := FunnelTitle.Top + ScaleY(4);
  FunnelHow.Top := Below(FunnelTitle, 2);
  ConsoleAgain.Top := Below(FunnelHow, 16);
  ConsoleStatus.Top := ConsoleAgain.Top;
  ConsoleStatus.Height := ConsolePage.SurfaceHeight - ConsoleStatus.Top;
end;

procedure RefreshConsole;
var
  P: Integer;
  Pc: String;
begin
  Mark(DnsMark, (FactDns = 'on') and (FactHttps = 'on'));
  Mark(ExpiryMark, FactExpiry = 'off');
  Mark(FunnelMark, FactFunnel = 'on');
  P := Find('.', FactHost);
  Pc := '이 PC';
  if P > 1 then
    Pc := '이 PC(' + Copy(FactHost, 1, P - 1) + ')';
  SetText(ExpiryHow, Pc + ' 줄 오른쪽 끝 ⋯ → [Disable key expiry].' + #13#10 + '안 하면 180일 뒤 다른 PC가 못 써요.');
  PlaceConsole;
  FunnelTitle.Visible := PublicCheck.Checked;
  FunnelMark.Visible := PublicCheck.Checked;
  FunnelHow.Visible := PublicCheck.Checked;
  FunnelButton.Visible := PublicCheck.Checked;
  FunnelButton.Enabled := (FactFunnel <> 'on') and LoginUrl(Status('funnelUrl'));
  if (CurJob = jobConsole) and (Status('message') <> '') then
    SetText(ConsoleStatus, Status('message'));
  ConsoleAgain.Visible := (CurJob = jobNone) and (ConsoleLeft <> '');
end;

procedure DnsClick(Sender: TObject);
begin
  OpenPage(DnsPageUrl);
end;

procedure MachinesClick(Sender: TObject);
begin
  OpenPage(MachinesPageUrl);
end;

procedure FunnelClick(Sender: TObject);
begin
  if LoginUrl(Status('funnelUrl')) then
    OpenPage(Status('funnelUrl'));
end;

procedure WatchConsole(Sender: TObject);
begin
  SetText(ConsoleStatus, '지금 상태를 보는 중이에요.');
  StartJob(jobConsole, PublicParam);
  RefreshConsole;
end;

procedure ConsoleEnded(State, Error, Hint: String);
begin
  if State = 'done' then
    SetText(ConsoleStatus, Status('message') + ' [다음]을 누르세요.')
  else if State = 'stopped' then
    SetText(ConsoleStatus, '지켜보기를 멈췄어요.')
  else
    SetText(ConsoleStatus, Trim(Error + ' ' + Hint));
  RefreshConsole;
end;

function LeaveConsole: Boolean;
var
  Why: String;
begin
  Result := True;
  if (FactDns = 'on') and (FactHttps = 'on') and (not PublicCheck.Checked or (FactFunnel = 'on')) then
    Why := '이대로 두면 180일 뒤 다른 PC가 못 써요.'
  else
    Why := '이대로 두면 다른 PC는 아직 못 써요.';
  if ConsoleLeft <> '' then
    Result := Ask('아직 남은 것이 있어요.' + #13#10 + ConsoleLeft + #13#10#13#10 + Why + #13#10 + '나중에 하기로 하고 넘어갈까요?');
  if Result then
    CancelJob;
end;

{ 한 줄: 할 일과 됨/남음, 방법, 오른쪽에 여는 단추. 방법은 단추 왼쪽에 문장마다 한 줄씩 적는다. }
function AddRow(Top: Integer; Title, How, ButtonText: String; Click: TNotifyEvent; var TitleLabel, MarkLabel: TNewStaticText; var Button: TNewButton): TNewStaticText;
begin
  Button := AddButton(ConsolePage, ConsolePage.SurfaceWidth - ScaleX(140), Top + ScaleY(4), ScaleX(140), ButtonText, Click);
  TitleLabel := AddTextAt(ConsolePage, 0, Top, ScaleX(170), Title);
  TitleLabel.Font.Style := [fsBold];
  MarkLabel := AddTextAt(ConsolePage, ScaleX(178), Top, ScaleX(50), '남음');
  MarkLabel.Font.Style := [fsBold];
  Result := AddTextAt(ConsolePage, 0, Below(TitleLabel, 2), Button.Left - ScaleX(12), How);
end;

procedure CreateConsolePage(AfterID: Integer);
var
  T, Title: TNewStaticText;
  B: TNewButton;
begin
  ConsolePage := CreateCustomPage(AfterID, '관리 콘솔에서 켤 것', 'Tailscale 관리 페이지에서 해요. 하고 나면 이 화면이 저절로 바뀌어요.');
  T := AddRow(0, '앱 주소와 HTTPS', '[Enable MagicDNS]와 맨 아래 [Enable HTTPS]를 누르세요.' + #13#10 + '단추가 안 보이면 이미 켜진 거예요.', 'DNS 페이지', @DnsClick, Title, DnsMark, B);
  ExpiryHow := AddRow(Below(T, 14), '로그인 만료 끄기', '이 PC 줄 오른쪽 끝 ⋯ → [Disable key expiry].' + #13#10 + '안 하면 180일 뒤 다른 PC가 못 써요.', 'Machines 페이지', @MachinesClick, Title, ExpiryMark, B);
  FunnelHow := AddRow(Below(ExpiryHow, 14), 'Funnel 허용', '다른 PC가 앱 주소로 들어오게 해요.' + #13#10 + '열린 페이지에서 허용하세요.', '허용 페이지', @FunnelClick, FunnelTitle, FunnelMark, FunnelButton);
  ConsoleAgain := AddButton(ConsolePage, ConsolePage.SurfaceWidth - ScaleX(140), Below(FunnelHow, 16), ScaleX(140), '다시 확인', @WatchConsole);
  ConsoleAgain.Visible := False;
  ConsoleStatus := AddStatus(ConsolePage, ConsoleAgain.Top, ConsoleAgain.Left - ScaleX(12), ScaleY(34));
  PlaceConsole;
end;

{ ── 마무리 ── }

function EnvFile: String;
begin
  Result := DataDir + '\pos.env';
end;

procedure StartWork(Repair: Boolean);
begin
  WorkMemo.Visible := False;
  WorkRetry.Visible := False;
  WorkOk := False;
  WizardForm.NextButton.Enabled := False;
  WorkPage.Description := '끝날 때까지 기다리세요. 누를 것은 없어요.';
  ShowBar(WorkBar, -1);
  if Repair then
  begin
    SetText(WorkStatus, '서비스를 등록하는 중이에요.');
    StartJob(jobRepair, '');
  end
  else
  begin
    SetText(WorkStatus, '처음 설정을 하는 중이에요. 몇 분 걸려요. 이 창을 그대로 두세요.');
    StartFinish;
  end;
end;

{ 설정 파일이 생겼으면 처음 설정을 다시 하지 않고 서비스 등록만 다시 한다(pos setup은 설정 파일이 있으면 거절한다). }
procedure WorkRetryClick(Sender: TObject);
begin
  StartWork((Mode = modeReinstall) or PasswordReady);
end;

procedure WorkEnded(State, Error, Hint: String);
var
  S: String;
  CanRetry: Boolean;
begin
  if (Status('password') = 'yes') or ((State = 'dead') and (Mode = modeFresh) and FileExists(EnvFile)) then
    PasswordReady := True;
  ResultUrl := Status('url');
  ResultPublic := Status('public');
  ResultPublicUrl := Status('publicUrl');
  ResultLeft := Status('left');
  ResultAgain := Status('again');
  WorkOk := State = 'done';
  OpenReady := WorkOk and (Status('open') = 'yes') and LocalUrl(ResultUrl);
  if WorkOk then
  begin
    Pin := '';
    GoNext;
    exit;
  end;
  if ResultAgain = '' then
    if (Mode = modeReinstall) or PasswordReady then
      ResultAgain := 'pos service install'
    else if IsTestInstall then
      ResultAgain := 'pos setup --service --test-install'
    else
      ResultAgain := 'pos setup --service';
  WorkBar.Visible := False;
  WorkPage.Description := '끝까지 하지 못했어요.';
  SetText(WorkStatus, '아래 글을 사진으로 찍어 두세요. [다음]을 누르면 나중에 이어서 할 수 있어요.');
  { 설정이 끝난 PC면 [다시 하기]가 서비스 등록만 다시 하므로 언제나 누를 수 있다. }
  CanRetry := PasswordReady or (Mode = modeReinstall) or (Status('retry') <> 'no');
  S := Error;
  if CanRetry then
    S := S + #13#10#13#10 + '문제를 고쳤으면 [다시 하기]를 누르세요. 그래도 안 되면:';
  if Hint <> '' then
    S := S + #13#10#13#10 + Hint;
  WorkMemo.Text := Fit(S, WorkMemo.Font, WorkMemo.Width - ScaleX(32)) + #13#10#13#10 + '관리자 권한 PowerShell에서 할 명령:' + #13#10 + ResultAgain;
  WorkMemo.Visible := True;
  WorkRetry.Visible := CanRetry;
  WizardForm.NextButton.Enabled := True;
end;

procedure CreateWorkPage(AfterID: Integer);
var
  Caption: String;
begin
  Caption := '마무리';
  if Mode = modeReinstall then
    Caption := '서비스 다시 등록';
  WorkPage := CreateCustomPage(AfterID, Caption, '');
  WorkStatus := AddStatus(WorkPage, 0, WorkPage.SurfaceWidth, ScaleY(48));
  WorkBar := AddBar(WorkPage, Below(WorkStatus, 6));
  WorkRetry := AddButton(WorkPage, 0, WorkPage.SurfaceHeight - WizardForm.NextButton.Height, ScaleX(110), '다시 하기', @WorkRetryClick);
  WorkRetry.Visible := False;
  WorkMemo := AddMemo(WorkPage, WorkPage.Surface, 0, WorkBar.Top, WorkPage.SurfaceWidth, WorkRetry.Top - WorkBar.Top - ScaleY(8));
end;

{ ── 자동 백업 암호 ── }

{ 설정 파일에서 읽는다. 기록(Log)이나 다른 파일에는 쓰지 않는다. }
function ReadPassword: String;
var
  Env: TArrayOfString;
  I: Integer;
begin
  Result := '';
  if LoadStringsFromFile(EnvFile, Env) then
    for I := 0 to GetArrayLength(Env) - 1 do
      if StartsWith('BACKUP_PASSWORD=', Env[I]) then
        Result := Trim(Copy(Env[I], 17, Length(Env[I])));
end;

procedure PasswordCheckClick(Sender: TObject);
begin
  if WizardForm.CurPageID = PasswordPage.ID then
    WizardForm.NextButton.Enabled := PasswordCheck.Checked;
end;

procedure EnterPassword;
begin
  PasswordEdit.Text := ReadPassword;
  if PasswordEdit.Text = '' then
    Say('백업 암호를 읽지 못했어요. 관리자 권한 메모장으로 이 파일을 열어 BACKUP_PASSWORD= 뒤의 글자를 종이에 적으세요:' + #13#10 + EnvFile, mbError);
  PasswordCheck.Checked := False;
  WizardForm.NextButton.Enabled := False;
end;

procedure CreatePasswordPage(AfterID: Integer);
var
  T: TNewStaticText;
begin
  PasswordPage := CreateCustomPage(AfterID, '자동 백업 암호', '지금 종이에 적으세요. 이 화면은 다시 나오지 않아요.');
  T := AddText(PasswordPage, 0, '매일 밤 백업 파일은 이 암호로 잠겨요. 큰 글자와 작은 글자를 구별해서 적으세요.');
  PasswordEdit := TNewEdit.Create(PasswordPage);
  PasswordEdit.Parent := PasswordPage.Surface;
  PasswordEdit.Left := 0;
  PasswordEdit.Top := Below(T, 12);
  PasswordEdit.Width := PasswordPage.SurfaceWidth;
  PasswordEdit.Font.Name := 'Consolas';
  PasswordEdit.Font.Size := 16;
  PasswordEdit.ReadOnly := True;
  { 글자가 골라진 채로 열리지 않게 한다. }
  PasswordEdit.TabStop := False;
  T := AddText(PasswordPage, Below(PasswordEdit, 14), '종이에 적어 메인 PC와 떨어진 곳에 두세요. 메인 PC가 망가지면 이 암호 없이는 백업을 풀 수 없어요.');
  PasswordCheck := AddCheck(PasswordPage, Below(T, 14), '종이에 적었어요');
  PasswordCheck.OnClick := @PasswordCheckClick;
end;

{ ── 끝 ── }

procedure EnterFinished;
var
  S, Left: String;
  Top: Integer;
begin
  if WorkOk then
  begin
    WizardForm.FinishedHeadingLabel.Caption := 'FoodBank POS를 깔았어요';
    S := '이 PC에서는 바탕화면의 [FoodBank POS]로 여세요.' + #13#10#13#10;
    if (ResultPublic = 'on') and PlainUrl(ResultPublicUrl) then
      S := S + '다른 PC의 앱 주소: ' + ResultPublicUrl + #13#10 + '관리 화면에서 등록 링크를 만들어 그 PC에서 한 번 열면 돼요.'
    else if ResultPublic = 'off' then
      S := S + '다른 PC는 아직 못 써요. 쓰려면 관리자 권한 PowerShell에서 pos prepare를 하세요.'
    else
      S := S + '다른 PC는 아직 못 써요. 아래 남은 일을 하면 쓸 수 있어요.';
  end
  else
  begin
    WizardForm.FinishedHeadingLabel.Caption := '아직 끝나지 않았어요';
    S := '프로그램은 깔았지만 설정을 마치지 못했어요. 문제를 고친 뒤 관리자 권한 PowerShell에서 이 명령을 하세요:' + #13#10#13#10 + ResultAgain;
  end;
  WizardForm.FinishedLabel.Top := Below(WizardForm.FinishedHeadingLabel, 10);
  WizardForm.FinishedLabel.Caption := Fit(S, WizardForm.FinishedLabel.Font, WizardForm.FinishedLabel.Width);
  WizardForm.FinishedLabel.AdjustHeight;

  Top := Below(WizardForm.FinishedLabel, 10);
  Left := ResultLeft;
  if Left <> '' then
  begin
    StringChangeEx(Left, ' | ', #13#10 + '- ', True);
    LeftMemo.Top := Top;
    LeftMemo.Height := OpenCheck.Top - Top - ScaleY(8);
    LeftMemo.Text := Fit('남은 일' + #13#10 + '- ' + Left, LeftMemo.Font, LeftMemo.Width - ScaleX(32));
    LeftMemo.Visible := True;
  end;
  OpenCheck.Visible := OpenReady;
  OpenCheck.Checked := OpenReady;
end;

procedure CreateFinishedControls;
begin
  OpenCheck := TNewCheckBox.Create(WizardForm);
  OpenCheck.Parent := WizardForm.FinishedPage;
  OpenCheck.Left := WizardForm.FinishedLabel.Left;
  OpenCheck.Width := WizardForm.FinishedLabel.Width;
  OpenCheck.Height := ScaleY(20);
  OpenCheck.Top := WizardForm.FinishedPage.Height - OpenCheck.Height - ScaleY(12);
  OpenCheck.Caption := 'FoodBank POS 열기';
  OpenCheck.Visible := False;
  LeftMemo := AddMemo(WizardForm, WizardForm.FinishedPage, WizardForm.FinishedLabel.Left, 0, WizardForm.FinishedLabel.Width, ScaleY(80));
end;

{ ── 그만두기 ──
  설치가 끝난 뒤에는 Inno가 취소 단추를 숨기고 창 닫기를 막는다. 설정을 시작하기 전(이 PC 준비 ~ 관리 콘솔에서 켤 것)에는
  그만둘 수 있게 단추와 창 닫기를 우리가 맡는다. 마무리와 암호 화면에서는 닫히지 않는다. }

function CanQuit: Boolean;
begin
  Result := False;
  if (Mode = modeFresh) and not Quitting then
    Result := (WizardForm.CurPageID = PrepPage.ID) or (WizardForm.CurPageID = LoginPage.ID) or (WizardForm.CurPageID = ConsolePage.ID);
end;

procedure QuitClick(Sender: TObject);
begin
  if (Hold > 0) or not CanQuit then
    exit;
  if not Ask('프로그램 파일만 깔렸고 처음 설정이 아직이에요. 지금 그만두면 앱을 쓸 수 없어요. 다시 하려면 이 설치 파일을 다시 실행하세요.' + #13#10#13#10 + '그만둘까요?') then
    exit;
  Quitting := True;
  CancelJob;
  { 남은 화면을 모두 건너뛰어(ShouldSkipPage) 바로 끝난다. }
  GoNext;
end;

procedure WizardCloseQuery(Sender: TObject; var CanClose: Boolean);
begin
  CanClose := False;
  QuitClick(Sender);
end;

{ 설치 뒤 화면마다: 뒤로는 숨기고(이미 한 일을 되돌릴 수 없다), 그만두기는 쓸 수 있는 화면에서만 보인다. }
procedure TakeOverButtons;
var
  Grayed: Longword;
begin
  WizardForm.OnCloseQuery := @WizardCloseQuery;
  WizardForm.BackButton.Visible := False;
  WizardForm.CancelButton.OnClick := @QuitClick;
  WizardForm.CancelButton.Caption := '그만두기';
  WizardForm.CancelButton.Enabled := True;
  WizardForm.CancelButton.Visible := CanQuit;
  Grayed := MenuGrayed;
  if CanQuit then
    Grayed := 0;
  EnableMenuItem(GetSystemMenu(WizardForm.Handle, False), SysClose, Grayed);
end;

{ ── 이어 주기(pos.iss의 이벤트가 부른다) ── }

procedure JobProgress;
var
  Id: Integer;
begin
  Id := WizardForm.CurPageID;
  if (Mode = modeFresh) and (Id = PrepPage.ID) then
  begin
    if (CurJob = jobReady) and (Status('message') <> '') then
    begin
      SetText(PrepStatus, Status('message'));
      ShowBar(PrepBar, StrToIntDef(Status('percent'), -1));
    end;
  end
  else if (Mode = modeFresh) and (Id = LoginPage.ID) then
    RefreshLogin
  else if (Mode = modeFresh) and (Id = ConsolePage.ID) then
    RefreshConsole
  else if Id = WorkPage.ID then
  begin
    if Status('message') <> '' then
      SetText(WorkStatus, Status('message'));
    ShowBar(WorkBar, StrToIntDef(Status('percent'), -1));
  end;
end;

procedure JobEnded(Job: TJob; State, Error, Hint: String);
var
  Id: Integer;
begin
  Id := WizardForm.CurPageID;
  if (Job = jobFinish) or (Job = jobRepair) then
    WorkEnded(State, Error, Hint)
  else if Id = PrepPage.ID then
    PrepEnded(Job, State, Error, Hint)
  else if Id = LoginPage.ID then
    LoginEnded(Job, State, Error, Hint)
  else if Id = ConsolePage.ID then
    ConsoleEnded(State, Error, Hint);
end;

procedure CreateWizardPages;
begin
  CurJob := jobNone;
  if Mode = modeReinstall then
  begin
    CreateWorkPage(wpInstalling);
    CreateFinishedControls;
    exit;
  end;
  if IsTestInstall then
    WizardForm.Caption := WizardForm.Caption + ' (시험 설치)';
  CreatePrepPage(wpInstalling);
  { 칸이 설명 바로 아래에 놓이므로, 설명은 만들기 전에 나눠 둔다. 화면의 폭은 모두 같다. }
  ManagerPage := CreateInputQueryPage(wpSelectTasks, '첫 책임자', '이 앱을 처음 관리할 사람',
    Fit('PIN은 책임자 본인이 정하세요. 앱을 열 때 이름을 고르고 PIN을 눌러요. 다른 직원은 나중에 관리 화면에서 더해요.', WizardForm.Font, PrepPage.SurfaceWidth));
  ManagerPage.Add('이름:', False);
  ManagerPage.Add('PIN(숫자 6자리):', True);
  ManagerPage.Add('PIN 한 번 더:', True);
  ManagerPage.Edits[0].MaxLength := 40;
  ManagerPage.Edits[1].MaxLength := 6;
  ManagerPage.Edits[2].MaxLength := 6;
  BackupPage := CreateInputDirPage(ManagerPage.ID, '매일 밤 백업', '백업 파일을 둘 폴더',
    Fit('매일 밤 DB를 암호를 건 백업 파일로 남겨요. 메인 PC가 고장 나도 남도록 외장 디스크를 권해요. 나중에 바꿀 수 있어요.', WizardForm.Font, PrepPage.SurfaceWidth),
    False, '');
  BackupPage.Add('');
  BackupPage.Values[0] := DataDir + '\backups';
  CreateLoginPage(PrepPage.ID);
  CreateConsolePage(LoginPage.ID);
  CreateWorkPage(ConsolePage.ID);
  CreatePasswordPage(WorkPage.ID);
  CreateFinishedControls;
end;

function SkipWizardPage(PageID: Integer): Boolean;
begin
  Result := Quitting;
  if Quitting or (Mode <> modeFresh) then
    exit;
  if PageID = ConsolePage.ID then
    Result := LoginSkipped or not SignedIn
  else if PageID = PasswordPage.ID then
    Result := not PasswordReady;
end;

{ 다음 단추. False면 그 화면에 그대로 있다. }
function LeaveWizardPage(PageID: Integer): Boolean;
begin
  Result := True;
  if Moving then
    exit;
  if Mode = modeFresh then
  begin
    if PageID = ManagerPage.ID then
      Result := CheckManagerPage
    else if PageID = BackupPage.ID then
      Result := CheckBackupPage
    else if PageID = PrepPage.ID then
      Result := LeavePrep
    else if PageID = ConsolePage.ID then
      Result := LeaveConsole
    else if PageID = PasswordPage.ID then
    begin
      Result := PasswordCheck.Checked;
      if Result then
        PasswordEdit.Text := '';
    end;
  end;
  if PageID = WorkPage.ID then
    Pin := '';
end;

procedure EnterWizardPage(PageID: Integer);
begin
  if PageID = wpFinished then
  begin
    TakeOverButtons;
    EnterFinished;
    exit;
  end;
  if Mode = modeFresh then
    if PageID = PrepPage.ID then
    begin
      TakeOverButtons;
      StartTimer;
      SetText(PrepStatus, '지금 상태를 보는 중이에요.');
      StartJob(jobLook, '');
      RefreshPrep;
    end
    else if PageID = LoginPage.ID then
    begin
      TakeOverButtons;
      EnterLogin;
    end
    else if PageID = ConsolePage.ID then
    begin
      TakeOverButtons;
      WatchConsole(nil);
    end
    else if PageID = PasswordPage.ID then
    begin
      TakeOverButtons;
      EnterPassword;
    end;
  if PageID = WorkPage.ID then
  begin
    TakeOverButtons;
    StartTimer;
    StartWork(Mode = modeReinstall);
  end;
end;

{ 마침을 누른 뒤: 앱 주소를 설치 파일을 실행한 사람의 권한으로 연다. }
procedure OpenAppAtEnd;
var
  Code: Integer;
begin
  if Quitting or not OpenReady or not OpenCheck.Checked or not LocalUrl(ResultUrl) then
    exit;
  try
    if not ShellExecAsOriginalUser('open', ResultUrl, '', '', SW_SHOWNORMAL, ewNoWait, Code) then
      Log('앱 주소를 열지 못함: ' + SysErrorMessage(Code));
  except
    Log('앱 주소를 열지 못함: ' + GetExceptionMessage);
  end;
end;
