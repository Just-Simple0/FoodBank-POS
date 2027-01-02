; 시험용: 화면은 우리 창이, 까는 일은 숨은 Inno가 맡는 섞기. 지어낸 파일만 깔고, 진짜 FoodBank POS와 이름도 폴더도 다르다.
#define Out "..\out"
[Setup]
AppId={{5D0B6B0E-5C0B-4B57-9C53-0E6B2B6E1F11}
AppName=FoodBank POS 창 시험
AppVersion=0.0.1
DefaultDirName={autopf}\FoodBankPOS-WindowTrial
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
WizardStyle=modern
OutputDir={#Out}
OutputBaseFilename=trial-mixed-setup
SetupIconFile=..\..\..\packaging\windows\foodbank-pos.ico
Compression=lzma2/max
SolidCompression=yes
SetupLogging=yes
[Languages]
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"
[Files]
Source: "{#Out}\win\*"; DestDir: "{tmp}\win"; Flags: dontcopy recursesubdirs
Source: "{#Out}\payload\*"; DestDir: "{app}\payload"; Flags: ignoreversion
Source: "{#Out}\payload\f01.bin"; DestDir: "{app}"; DestName: "last.bin"; Flags: ignoreversion
; 일부러 실패: 없는 파일을 깔게 해서, 도중에 막혔을 때 깔던 것을 되돌리는지 본다.
Source: "{app}\no-such-file.bin"; DestDir: "{app}\late"; Flags: external; Check: Failing
[Code]
var Status: String;
function InitializeSetup: Boolean;
var Code: Integer; Exe, Query: String;
begin
  Result := True;
  Status := ExpandConstant('{param:STATUS|}');
  if WizardSilent then exit;
  { 사람이 두 번 누른 것. 창을 풀어 띄우고, 창이 이 파일을 다시 조용히 부른다. 창을 못 띄우면(코드 3) 보통 마법사로 이어 간다. }
  ExtractTemporaryFiles('{tmp}\win\*');
  Exe := ExpandConstant('{tmp}') + '\win\FoodBankPOS-Window.exe';
  if not FileExists(Exe) then Exe := ExpandConstant('{tmp}') + '\{tmp}\win\FoodBankPOS-Window.exe';
  Log('window: ' + Exe);
  Query := ExpandConstant('{param:QUERY|view=setup&engine=1}');
  if not Exec(Exe, '--view=setup "--query=' + Query + '" "--engine=' + ExpandConstant('{srcexe}') + '" ' + ExpandConstant('{param:WINARGS|}'), '', SW_SHOW, ewWaitUntilTerminated, Code) then Code := 3;
  Log('window exit: ' + IntToStr(Code));
  Result := Code = 3;
end;
procedure CurInstallProgressChanged(Cur, Max: Integer);
begin
  if (Status <> '') and (Max > 0) then SaveStringToFile(Status, IntToStr(Cur * 100 / Max), False);
end;
function Failing: Boolean;
begin
  Result := ExpandConstant('{param:FAIL|0}') = '1';
end;
