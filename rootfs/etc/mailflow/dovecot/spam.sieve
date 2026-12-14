require ["fileinto", "mailbox"];
# Messages Rspamd flagged as spam go to Junk.
if anyof (header :contains "X-Spam" "Yes", header :contains "X-Spam-Flag" "YES") {
  fileinto :create "Junk";
  stop;
}
