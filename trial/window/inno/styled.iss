; 시험용: 지금의 Inno 마법사를 꾸밀 수 있는 만큼 꾸민 모습. 아무것도 깔지 않는다.
#define Out "..\out"
[Setup]
AppId={{5D0B6B0E-5C0B-4B57-9C53-0E6B2B6E1F12}
AppName=FoodBank POS
AppVersion=1.1.0
AppVerName=FoodBank POS 꾸민 마법사 시험
DefaultDirName={tmp}\x
CreateAppDir=no
Uninstallable=no
PrivilegesRequired=lowest
WizardStyle=modern
WizardBackImageFile=back-*.png
WizardImageFile=
WizardSmallImageFile=small.png
OutputDir={#Out}
OutputBaseFilename=trial-styled-setup
SetupIconFile=..\..\..\packaging\windows\foodbank-pos.ico
[Languages]
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"
[Files]
Source: "asta.ttf"; Flags: dontcopy
[Code]
function AddFontResourceEx(Name: String; Fl: Cardinal; Res: Integer): Integer; external 'AddFontResourceExW@gdi32.dll stdcall';
procedure InitializeWizard;
var P: TInputQueryWizardPage; Q: TWizardPage; B: TNewProgressBar; C: TNewCheckBox; T: TNewStaticText;
begin
  ExtractTemporaryFile('asta.ttf');
  Log('font added: ' + IntToStr(AddFontResourceEx(ExpandConstant('{tmp}\asta.ttf'), $10, 0)));
  WizardForm.Font.Name := 'Asta Sans';
  WizardForm.PageNameLabel.Font.Name := 'Asta Sans';
  WizardForm.PageNameLabel.Font.Size := 14;
  WizardForm.PageNameLabel.Font.Style := [];
  WizardForm.PageNameLabel.Height := ScaleY(26);
  WizardForm.PageDescriptionLabel.Top := WizardForm.PageNameLabel.Top + ScaleY(28);
  WizardForm.PageDescriptionLabel.Left := WizardForm.PageNameLabel.Left;
  WizardForm.PageNameLabel.Font.Color := $203D16;
  P := CreateInputQueryPage(wpWelcome, '앱을 처음 관리할 사람', '다른 직원과 책임자는 설치한 뒤 앱에서 더해요.', '');
  P.Add('이름', False); P.Add('PIN 6자리', True); P.Add('PIN 한 번 더', True);
  Q := CreateCustomPage(P.ID, '이 PC를 준비할게요', '필요 없는 것은 빼도 돼요.');
  C := TNewCheckBox.Create(Q); C.Parent := Q.Surface; C.Width := Q.SurfaceWidth; C.Caption := '전원에 꽂혀 있을 때 잠들지 않게 하기'; C.Checked := True;
  T := TNewStaticText.Create(Q); T.Parent := Q.Surface; T.Top := C.Top + C.Height + ScaleY(4); T.Left := ScaleX(20); T.Caption := '이 PC가 잠들면 다른 PC에서 못 써요. 화면만 꺼지는 것은 그대로예요.'; T.Font.Color := $5C625F;
  C := TNewCheckBox.Create(Q); C.Parent := Q.Surface; C.Top := T.Top + T.Height + ScaleY(14); C.Width := Q.SurfaceWidth; C.Caption := '다른 PC에서도 쓰기'; C.Checked := True;
  B := TNewProgressBar.Create(Q); B.Parent := Q.Surface; B.Top := C.Top + C.Height + ScaleY(24); B.Width := Q.SurfaceWidth; B.Height := ScaleY(12); B.Position := 62;
end;
