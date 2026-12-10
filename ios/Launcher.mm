#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

#include <SDL3/SDL_video.h>

#include <exception>
#include <fstream>
#include <utility>

#include "Launcher.h"
#include "tools/setup/install.h"
#include "tools/setup/stfs.h"

namespace {

namespace fs = std::filesystem;

bool Ready(const fs::path& root) {
  std::error_code error;
  return fs::is_regular_file(root / "game/default.xex", error) &&
         fs::is_regular_file(root / "game/default.xexp", error) &&
         fs::is_directory(root / "tu/pac", error);
}

NSString* Text(const std::string& value) {
  return [[NSString alloc] initWithBytes:value.data() length:value.size()
                                encoding:NSUTF8StringEncoding] ?: @"Unknown error";
}

UILabel* Label(NSString* text, UIFontTextStyle style, UIColor* color) {
  UILabel* label = [UILabel new];
  label.text = text;
  label.font = [UIFont preferredFontForTextStyle:style];
  label.adjustsFontForContentSizeCategory = YES;
  label.textColor = color;
  label.numberOfLines = 0;
  return label;
}

UIButton* Button(NSString* title, BOOL prominent) {
  UIButtonConfiguration* config = prominent ? [UIButtonConfiguration filledButtonConfiguration]
                                            : [UIButtonConfiguration tintedButtonConfiguration];
  config.title = title;
  config.cornerStyle = UIButtonConfigurationCornerStyleMedium;
  config.buttonSize = UIButtonConfigurationSizeMedium;
  config.baseBackgroundColor = [UIColor colorWithRed:1.0 green:0.62 blue:0.25 alpha:1];
  if (prominent) config.baseForegroundColor = UIColor.blackColor;
  UIButton* button = [UIButton buttonWithConfiguration:config primaryAction:nil];
  NSLayoutConstraint* minimumHeight =
      [button.heightAnchor constraintGreaterThanOrEqualToConstant:44];
  minimumHeight.priority = UILayoutPriorityRequired - 1;
  minimumHeight.active = YES;
  return button;
}

}  // namespace

@interface RSLauncherController : UIViewController <UIDocumentPickerDelegate> {
 @public
  fs::path documents;
  fs::path user_data;
  realsteel::ios::Play play;
 @private
  fs::path ready_root_;
  rs::setup::Scan packages_;
  UILabel* instructions_;
  UILabel* game_;
  UILabel* update_;
  UILabel* status_;
  UIProgressView* progress_;
  UIButton* choose_;
  UIButton* install_;
  UIButton* play_;
  UIButton* refresh_;
}
@end

@implementation RSLauncherController

- (void)viewDidLoad {
  [super viewDidLoad];
  self.overrideUserInterfaceStyle = UIUserInterfaceStyleDark;
  self.view.backgroundColor = [UIColor colorWithRed:0.07 green:0.08 blue:0.10 alpha:1];

  UIScrollView* scroll = [UIScrollView new];
  scroll.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:scroll];
  UILayoutGuide* safe = self.view.safeAreaLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [scroll.topAnchor constraintEqualToAnchor:safe.topAnchor],
    [scroll.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor],
    [scroll.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],
    [scroll.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor]
  ]];

  UILabel* title = Label(@"ReCompiled Steel", UIFontTextStyleTitle2, UIColor.labelColor);
  instructions_ =
      Label(@"Choose your Xbox 360 game and Title Update. Unzip the archives in Files first.",
            UIFontTextStyleBody, UIColor.secondaryLabelColor);
  game_ = Label(nil, UIFontTextStyleHeadline, UIColor.labelColor);
  update_ = Label(nil, UIFontTextStyleHeadline, UIColor.labelColor);
  status_ = Label(nil, UIFontTextStyleFootnote, UIColor.secondaryLabelColor);
  progress_ = [[UIProgressView alloc] initWithProgressViewStyle:UIProgressViewStyleDefault];
  progress_.progressTintColor = UIColor.systemOrangeColor;
  progress_.hidden = YES;
  choose_ = Button(@"Choose files", NO);
  refresh_ = Button(@"Check Import folder", NO);
  install_ = Button(@"Install game", YES);
  play_ = Button(@"Play", YES);
  [choose_ addTarget:self action:@selector(chooseFiles) forControlEvents:UIControlEventTouchUpInside];
  [refresh_ addTarget:self action:@selector(refresh) forControlEvents:UIControlEventTouchUpInside];
  [install_ addTarget:self action:@selector(installGame) forControlEvents:UIControlEventTouchUpInside];
  [play_ addTarget:self action:@selector(startGame) forControlEvents:UIControlEventTouchUpInside];

  UIStackView* stack = [[UIStackView alloc] initWithArrangedSubviews:@[
    title, instructions_, game_, update_, choose_, refresh_, install_, play_, progress_, status_
  ]];
  stack.axis = UILayoutConstraintAxisVertical;
  stack.spacing = 8;
  stack.translatesAutoresizingMaskIntoConstraints = NO;
  [stack setCustomSpacing:12 afterView:instructions_];
  [scroll addSubview:stack];
  UILayoutGuide* content = scroll.contentLayoutGuide;
  UILayoutGuide* frame = scroll.frameLayoutGuide;
  NSLayoutConstraint* preferredWidth =
      [stack.widthAnchor constraintEqualToAnchor:frame.widthAnchor constant:-32];
  preferredWidth.priority = UILayoutPriorityDefaultHigh;
  [NSLayoutConstraint activateConstraints:@[
    [stack.topAnchor constraintEqualToAnchor:content.topAnchor constant:16],
    [stack.bottomAnchor constraintEqualToAnchor:content.bottomAnchor constant:-16],
    [content.widthAnchor constraintEqualToAnchor:frame.widthAnchor],
    [stack.centerXAnchor constraintEqualToAnchor:frame.centerXAnchor],
    [stack.widthAnchor constraintLessThanOrEqualToConstant:400],
    [stack.widthAnchor constraintLessThanOrEqualToAnchor:frame.widthAnchor constant:-32],
    preferredWidth
  ]];
  [self refresh];
}

- (void)setBusy:(BOOL)busy {
  choose_.enabled = !busy;
  refresh_.enabled = !busy;
  install_.enabled = !busy && !packages_.game.empty() && !packages_.update.empty();
  play_.enabled = !busy && !ready_root_.empty();
}

- (void)refresh {
  ready_root_.clear();
  const auto installed = documents / "Installed";
  const auto folder = documents / "Import";
  std::error_code error;
  fs::create_directories(folder, error);
  if (Ready(documents)) {
    ready_root_ = documents;
  } else if (fs::is_regular_file(installed / ".complete", error) && Ready(installed)) {
    ready_root_ = installed;
  }
  packages_ = ready_root_.empty() ? rs::setup::ScanFolder(folder) : rs::setup::Scan{};
  instructions_.hidden = !ready_root_.empty();
  game_.text = !ready_root_.empty() ? @"Game · Installed"
      : packages_.game.empty() ? @"Game · Missing" : @"Game · Ready to install";
  update_.text = !ready_root_.empty() ? @"Title Update · Installed"
      : packages_.update.empty() ? @"Title Update · Missing" : @"Title Update · Ready to install";
  choose_.hidden = !ready_root_.empty();
  refresh_.hidden = !ready_root_.empty();
  install_.hidden = !ready_root_.empty() || packages_.game.empty() || packages_.update.empty();
  play_.hidden = ready_root_.empty();
  progress_.hidden = YES;
  status_.text = ready_root_.empty() && install_.hidden
      ? @"You can also copy the packages to ReCompiled Steel → Import in Files."
      : @"";
  [self setBusy:NO];
}

- (void)chooseFiles {
  UIDocumentPickerViewController* picker =
      [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeItem] asCopy:YES];
  picker.modalPresentationStyle = UIModalPresentationFullScreen;
  picker.allowsMultipleSelection = YES;
  picker.delegate = self;
  [self presentViewController:picker animated:YES completion:nil];
}

- (void)documentPicker:(UIDocumentPickerViewController*)controller
    didPickDocumentsAtURLs:(NSArray<NSURL*>*)urls {
  (void)controller;
  [self setBusy:YES];
  status_.text = @"Checking selected files…";
  const auto folder = documents / "Import";
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSString* failure = nil;
    for (NSURL* url in urls) {
      const char* path = url.fileSystemRepresentation;
      if (!path) {
        failure = @"Files did not provide a readable copy of the selected package.";
        continue;
      }
      const fs::path source(path);
      const auto identity = rs::stfs::Identify(source);
      const char* name = nullptr;
      if (identity.stfs && identity.title_id == rs::setup::kTitleId) {
        if (identity.content_type == rs::setup::kTypeGame) name = "game.stfs";
        if (identity.content_type == rs::setup::kTypeUpdate) name = "title.stfs";
      }
      if (!name) {
        failure = @"Choose the Xbox 360 package files after unzipping the archives.";
        continue;
      }
      const auto staged = folder / (std::string(name) + ".partial");
      std::error_code error;
      fs::copy_file(source, staged, fs::copy_options::overwrite_existing, error);
      if (!error) fs::rename(staged, folder / name, error);
      if (error) {
        failure = Text(error.message());
        fs::remove(staged, error);
      }
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      [self refresh];
      if (failure) self->status_.text = failure;
    });
  });
}

- (void)installGame {
  if (packages_.game.empty() || packages_.update.empty()) return;
  [self setBusy:YES];
  progress_.progress = 0;
  progress_.hidden = NO;
  status_.text = @"Installing…";
  const rs::setup::Plan plan{packages_.game, packages_.update, {},
                            documents / "Installed", user_data};
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      std::string error;
      double last = -1;
      const auto log_path = plan.dest.parent_path() / "install.log";
      std::ofstream install_log(log_path, std::ios::trunc);
      install_log << "Install started\n" << std::flush;
      bool ok = false;
      try {
        ok = rs::setup::Run(plan, [&](const std::string& line) {
            install_log << line << '\n' << std::flush;
          },
          [&](double fraction, const std::string& stage) {
            if (fraction - last < 0.01 && fraction < 1) return;
            last = fraction;
            install_log << static_cast<int>(fraction * 100) << "% " << stage << '\n' << std::flush;
            NSString* title = Text(stage);
            dispatch_async(dispatch_get_main_queue(), ^{
              self->progress_.progress = static_cast<float>(fraction);
              self->status_.text = title;
            });
          }, &error);
        if (ok) {
          const auto staged = plan.dest / ".complete.partial";
          std::ofstream marker(staged, std::ios::trunc);
          marker.close();
          std::error_code ec;
          if (marker) fs::rename(staged, plan.dest / ".complete", ec);
          if (!marker || ec) error = "Could not save the installation status.";
        }
      } catch (const std::exception& ex) {
        error = ex.what();
      }
      if (ok && error.empty()) install_log << "Install completed\n";
      else install_log << "Install failed: " << error << '\n';
      install_log.close();
      NSString* message = ok && error.empty() ? @"Installation complete."
          : Text(error.empty() ? "Installation failed." : error);
      dispatch_async(dispatch_get_main_queue(), ^{
        std::ofstream ui_log(log_path, std::ios::app);
        ui_log << "Refreshing launcher after install\n" << std::flush;
        [self refresh];
        self->status_.text = message;
        ui_log << "Launcher refreshed, Play enabled=" << (self->play_.enabled ? 1 : 0) << '\n';
      });
    }
  });
}

- (void)startGame {
  if (ready_root_.empty() || !play) return;
  const auto game = ready_root_ / "game";
  const auto update = ready_root_ / "tu";
  auto launch = std::move(play);
  [self dismissViewControllerAnimated:NO completion:^{ launch(game, update); }];
}

@end

namespace realsteel::ios {

bool ShowLauncher(const fs::path& documents, const fs::path& user_data, Play play) {
  if (documents.empty()) return false;
  int count = 0;
  SDL_Window** windows = SDL_GetWindows(&count);
  SDL_Window* window = windows && count > 0 ? windows[0] : nullptr;
  SDL_free(windows);
  if (!window) return false;
  const auto properties = SDL_GetWindowProperties(window);
  auto* native = (__bridge UIWindow*)SDL_GetPointerProperty(
      properties, SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER, nullptr);
  UIViewController* parent = native.rootViewController;
  if (!parent) return false;
  auto* launcher = [RSLauncherController new];
  launcher->documents = documents;
  launcher->user_data = user_data;
  launcher->play = std::move(play);
  launcher.modalPresentationStyle = UIModalPresentationFullScreen;
  dispatch_async(dispatch_get_main_queue(), ^{
    [parent presentViewController:launcher animated:NO completion:nil];
  });
  return true;
}

}  // namespace realsteel::ios
